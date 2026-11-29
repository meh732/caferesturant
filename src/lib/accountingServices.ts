import { db, BankAccount, CashBox, Cheque, FinancialTransaction, Order, Expense, SalaryPayment } from './db';
import { triggerServerDbSync } from './serverSync';
import { getCurrencyUnit, posToAccountingAmount } from './utils';
import { assertFiscalYearOpenForDate, findFiscalYearForDate } from './fiscalYearService';
import { recordChequeJournalEntry } from './accountingJournalService';

/**
 * Generate a sequential or unique transaction number: TX-1001, TX-1002, ...
 */
export async function generateTransactionNumber(): Promise<string> {
  try {
    const lastTx = await db.financialTransactions.orderBy('id').last();
    const nextNum = (lastTx?.id || 0) + 1001;
    return `TX-${nextNum}`;
  } catch {
    return `TX-${Date.now().toString().slice(-6)}`;
  }
}

/**
 * Automatically records financial impacts when a customer order is paid at POS.
 * Updates bank or cashbox balance and logs a financial transaction.
 * If cheque, creates a received cheque in the cheque registry.
 */
export async function processOrderPayment(order: Order): Promise<void> {
  try {
    const now = new Date(order.createdAt || new Date());
    const txNum = await generateTransactionNumber();
    // Convert POS invoice amounts (e.g. Toman) automatically into Accounting currency (e.g. Rial)
    const accountingTotal = posToAccountingAmount(order.total || 0, order.currencyUnit);
    const accountingCardAmt = posToAccountingAmount(order.cardAmount || 0, order.currencyUnit);
    const accountingCashAmt = posToAccountingAmount(order.cashAmount || 0, order.currencyUnit);

    // 1. Payment via Card / Bank POS
    if (order.paymentMethod === 'card' || (!order.paymentMethod && !order.cashBoxId)) {
      let bank: BankAccount | undefined;
      if (order.bankAccountId) {
        bank = await db.bankAccounts.get(order.bankAccountId);
      }
      if (!bank) {
        bank = await db.bankAccounts.filter(b => b.isActive && b.isDefaultPos).first();
      }
      if (!bank) {
        bank = await db.bankAccounts.filter(b => b.isActive).first();
      }

      if (bank?.id) {
        const newBalance = (bank.balance || 0) + accountingTotal;
        await db.bankAccounts.update(bank.id, { balance: newBalance });

        await db.financialTransactions.add({
          transactionNumber: txNum,
          type: 'income_sale',
          category: 'فروش صندوق (کارتخوان)',
          amount: accountingTotal,
          targetType: 'bank',
          targetId: bank.id,
          targetName: bank.bankName,
          orderId: order.id,
          trackingCode: order.posTrackingCode || `INV-${order.invoiceNumber}`,
          date: now,
          description: `دریافت وجه فاکتور فروش شماره ${order.invoiceNumber} از طریق دستگاه پوز ${bank.bankName}`,
          balanceAfter: newBalance,
          createdAt: now,
        });
      }
    }

    // 2. Payment via Cash Desk
    else if (order.paymentMethod === 'cash') {
      let cashbox: CashBox | undefined;
      if (order.cashBoxId) {
        cashbox = await db.cashBoxes.get(order.cashBoxId);
      }
      if (!cashbox) {
        cashbox = await db.cashBoxes.filter(c => c.isActive && c.isDefault).first();
      }
      if (!cashbox) {
        cashbox = await db.cashBoxes.filter(c => c.isActive).first();
      }

      if (cashbox?.id) {
        const newBalance = (cashbox.balance || 0) + accountingTotal;
        await db.cashBoxes.update(cashbox.id, { balance: newBalance });

        await db.financialTransactions.add({
          transactionNumber: txNum,
          type: 'income_sale',
          category: 'فروش صندوق (نقدی)',
          amount: accountingTotal,
          targetType: 'cashbox',
          targetId: cashbox.id,
          targetName: cashbox.name,
          orderId: order.id,
          trackingCode: `INV-${order.invoiceNumber}`,
          date: now,
          description: `دریافت وجه نقد فاکتور فروش شماره ${order.invoiceNumber} به ${cashbox.name}`,
          balanceAfter: newBalance,
          createdAt: now,
        });
      }
    }

    // 3. Payment via Mixed (Card + Cash)
    else if (order.paymentMethod === 'mixed') {
      const cardAmt = accountingCardAmt;
      const cashAmt = accountingCashAmt;

      if (cardAmt > 0) {
        let bank = order.bankAccountId ? await db.bankAccounts.get(order.bankAccountId) : undefined;
        if (!bank) bank = await db.bankAccounts.filter(b => b.isActive && b.isDefaultPos).first() || await db.bankAccounts.filter(b => b.isActive).first();
        if (bank?.id) {
          const newBal = (bank.balance || 0) + cardAmt;
          await db.bankAccounts.update(bank.id, { balance: newBal });
          await db.financialTransactions.add({
            transactionNumber: `${txNum}-1`,
            type: 'income_sale',
            category: 'فروش صندوق (کارتخوان - ترکیبی)',
            amount: cardAmt,
            targetType: 'bank',
            targetId: bank.id,
            targetName: bank.bankName,
            orderId: order.id,
            trackingCode: order.posTrackingCode || `INV-${order.invoiceNumber}`,
            date: now,
            description: `دریافت بخش کارتخوان فاکتور فروش ${order.invoiceNumber} به حساب ${bank.bankName}`,
            balanceAfter: newBal,
            createdAt: now,
          });
        }
      }

      if (cashAmt > 0) {
        let cashbox = order.cashBoxId ? await db.cashBoxes.get(order.cashBoxId) : undefined;
        if (!cashbox) cashbox = await db.cashBoxes.filter(c => c.isActive && c.isDefault).first() || await db.cashBoxes.filter(c => c.isActive).first();
        if (cashbox?.id) {
          const newBal = (cashbox.balance || 0) + cashAmt;
          await db.cashBoxes.update(cashbox.id, { balance: newBal });
          await db.financialTransactions.add({
            transactionNumber: `${txNum}-2`,
            type: 'income_sale',
            category: 'فروش صندوق (نقدی - ترکیبی)',
            amount: cashAmt,
            targetType: 'cashbox',
            targetId: cashbox.id,
            targetName: cashbox.name,
            orderId: order.id,
            trackingCode: `INV-${order.invoiceNumber}`,
            date: now,
            description: `دریافت بخش نقدی فاکتور فروش ${order.invoiceNumber} به ${cashbox.name}`,
            balanceAfter: newBal,
            createdAt: now,
          });
        }
      }
    }

    // 4. Payment via Cheque (چک دریافتی)
    else if (order.paymentMethod === 'cheque' && order.chequeNumber) {
      const fy = await findFiscalYearForDate(now);
      const chequeId = await db.cheques.add({
        type: 'received',
        chequeNumber: order.chequeNumber,
        sayadNumber: order.chequeSayad,
        bankName: order.chequeBankName || 'بانک مشتری',
        amount: accountingTotal,
        issueDate: now,
        dueDate: order.chequeDueDate ? new Date(order.chequeDueDate) : now,
        drawerName: order.chequeDrawer || order.customerName || 'مشتری',
        recipientName: 'فروشگاه من',
        orderId: order.id,
        bankAccountId: order.bankAccountId,
        fiscalYearId: fy?.id,
        status: 'pending',
        notes: `چک دریافتی بابت تسویه فاکتور فروش شماره ${order.invoiceNumber}`,
        createdAt: now,
      });

      await db.financialTransactions.add({
        transactionNumber: txNum,
        type: 'cheque_deposit',
        category: 'چک صیادی دریافتی (در جریان وصول)',
        amount: accountingTotal,
        chequeId: chequeId as number,
        orderId: order.id,
        trackingCode: order.chequeSayad || order.chequeNumber,
        date: now,
        description: `ثبت چک صیادی دریافتی شماره ${order.chequeNumber} بابت فاکتور فروش ${order.invoiceNumber}`,
        createdAt: now,
      });
    }

    // 5. Payment via Customer Club Wallet (کسر از کیف پول باشگاه مشتریان)
    else if (order.paymentMethod === 'wallet') {
      let customer = order.customerId ? await db.customers.get(order.customerId) : undefined;
      if (!customer && order.customerPhone?.trim()) {
        customer = await db.customers.where('phone').equals(order.customerPhone.trim()).first();
      }
      if (!customer && order.customerSubscriptionCode?.trim()) {
        customer = await db.customers.where('subscriptionCode').equals(order.customerSubscriptionCode.trim()).first();
      }

      if (customer?.id) {
        const currentWallet = customer.walletBalance || 0;
        const newWallet = currentWallet - accountingTotal;
        await db.customers.update(customer.id, { walletBalance: newWallet });

        await db.customerWalletTransactions.add({
          customerId: customer.id,
          customerPhone: customer.phone,
          customerName: customer.name || order.customerName,
          type: 'purchase_deduction',
          amount: accountingTotal,
          walletBalanceAfter: newWallet,
          paymentMethod: 'wallet',
          orderId: order.id,
          invoiceNumber: order.invoiceNumber,
          trackingCode: `INV-${order.invoiceNumber}`,
          description: `کسر از کیف پول بابت تسویه فاکتور فروش شماره #${order.invoiceNumber}`,
          date: now,
          createdAt: now,
        });

        await db.financialTransactions.add({
          transactionNumber: txNum,
          type: 'wallet_deduction',
          category: 'فروش صندوق (کسر از کیف پول مشتری)',
          amount: accountingTotal,
          sourceType: 'customer',
          sourceId: customer.id,
          sourceName: customer.name || customer.phone,
          orderId: order.id,
          customerId: customer.id,
          trackingCode: `INV-${order.invoiceNumber}`,
          date: now,
          description: `تسویه فاکتور فروش #${order.invoiceNumber} از محل کیف پول مشتری (${customer.name || customer.phone} - اشتراک ${customer.subscriptionCode || '-'})`,
          balanceAfter: newWallet,
          createdAt: now,
        });
      }
    }

    // 6. Payment via Customer Credit / On-Account (فروش نسیه به حساب مشتری خاص)
    else if (order.paymentMethod === 'credit') {
      let customer = order.customerId ? await db.customers.get(order.customerId) : undefined;
      if (!customer && order.customerPhone?.trim()) {
        customer = await db.customers.where('phone').equals(order.customerPhone.trim()).first();
      }
      if (!customer && order.customerSubscriptionCode?.trim()) {
        customer = await db.customers.where('subscriptionCode').equals(order.customerSubscriptionCode.trim()).first();
      }

      if (customer?.id) {
        await db.customerWalletTransactions.add({
          customerId: customer.id,
          customerPhone: customer.phone,
          customerName: customer.name || order.customerName,
          type: 'credit_purchase',
          amount: accountingTotal,
          walletBalanceAfter: customer.walletBalance || 0,
          paymentMethod: 'credit',
          orderId: order.id,
          invoiceNumber: order.invoiceNumber,
          trackingCode: `INV-${order.invoiceNumber}`,
          description: `ثبت فاکتور فروش نسیه (به حساب مشتری) شماره #${order.invoiceNumber}`,
          date: now,
          createdAt: now,
        });
      }
    }

    // 7. Award Customer Club Loyalty Points & Optional Cashback on Paid Orders
    if (order.customerPhone?.trim() || order.customerId || order.customerSubscriptionCode?.trim()) {
      let clubMember = order.customerId ? await db.customers.get(order.customerId) : undefined;
      if (!clubMember && order.customerPhone?.trim()) {
        clubMember = await db.customers.where('phone').equals(order.customerPhone.trim()).first();
      }
      if (!clubMember && order.customerSubscriptionCode?.trim()) {
        clubMember = await db.customers.where('subscriptionCode').equals(order.customerSubscriptionCode.trim()).first();
      }
      if (clubMember?.id && accountingTotal > 0) {
        const pointStep = getCurrencyUnit() === 'rial' ? 1000000 : 100000;
        const earnedPoints = Math.max(1, Math.floor(accountingTotal / pointStep));
        const newPoints = (clubMember.loyaltyPoints || 0) + earnedPoints;
        const updates: Partial<import('./db').Customer> = {
          loyaltyPoints: newPoints,
        };

        // If customer has cashbackPercent > 0 and didn't pay by wallet/credit, credit cashback to wallet
        if ((clubMember.cashbackPercent || 0) > 0 && order.paymentMethod !== 'wallet' && order.paymentMethod !== 'credit') {
          const cashbackAmt = Math.round((accountingTotal * (clubMember.cashbackPercent || 0)) / 100);
          if (cashbackAmt > 0) {
            const newWalletBal = (clubMember.walletBalance || 0) + cashbackAmt;
            updates.walletBalance = newWalletBal;
            await db.customerWalletTransactions.add({
              customerId: clubMember.id,
              customerPhone: clubMember.phone,
              customerName: clubMember.name,
              type: 'cashback',
              amount: cashbackAmt,
              walletBalanceAfter: newWalletBal,
              orderId: order.id,
              invoiceNumber: order.invoiceNumber,
              trackingCode: `CB-${order.invoiceNumber}`,
              description: `پاداش کش‌بک باشگاه مشتریان (${clubMember.cashbackPercent}%) بابت فاکتور #${order.invoiceNumber}`,
              date: now,
              createdAt: now,
            });
          }
        }

        await db.customers.update(clubMember.id, updates);
      }
    }

    triggerServerDbSync(100);
  } catch (err) {
    console.error('Error in processOrderPayment:', err);
  }
}

/**
 * Automatically records financial impacts when an expense or purchase invoice is saved.
 */
export async function processExpensePayment(expense: Expense): Promise<void> {
  try {
    const now = new Date(expense.date || new Date());
    const txNum = await generateTransactionNumber();

    // If paid via Card / Bank
    if (expense.status === 'paid' && expense.paymentMethod === 'card' && expense.bankAccountId) {
      const bank = await db.bankAccounts.get(expense.bankAccountId);
      if (bank?.id) {
        const newBalance = (bank.balance || 0) - expense.amount;
        await db.bankAccounts.update(bank.id, { balance: newBalance });

        await db.financialTransactions.add({
          transactionNumber: txNum,
          type: 'expense_purchase',
          category: expense.type === 'material' ? 'خرید مواد اولیه' : 'هزینه جاری / اداری',
          amount: expense.amount,
          sourceType: 'bank',
          sourceId: bank.id,
          sourceName: bank.bankName,
          expenseId: expense.id,
          trackingCode: expense.invoiceNumber || undefined,
          date: now,
          description: `پرداخت فاکتور ${expense.title} (طرف‌حساب: ${expense.supplierOrPerson || 'نامشخص'}) از حساب ${bank.bankName}`,
          balanceAfter: newBalance,
          createdAt: now,
        });
      }
    }

    // If paid via Cash Desk
    else if (expense.status === 'paid' && expense.paymentMethod === 'cash' && expense.cashBoxId) {
      const cashbox = await db.cashBoxes.get(expense.cashBoxId);
      if (cashbox?.id) {
        const newBalance = (cashbox.balance || 0) - expense.amount;
        await db.cashBoxes.update(cashbox.id, { balance: newBalance });

        await db.financialTransactions.add({
          transactionNumber: txNum,
          type: 'expense_purchase',
          category: expense.type === 'material' ? 'خرید مواد اولیه' : 'هزینه جاری / اداری',
          amount: expense.amount,
          sourceType: 'cashbox',
          sourceId: cashbox.id,
          sourceName: cashbox.name,
          expenseId: expense.id,
          trackingCode: expense.invoiceNumber || undefined,
          date: now,
          description: `پرداخت نقدی فاکتور ${expense.title} (طرف‌حساب: ${expense.supplierOrPerson || 'نامشخص'}) از ${cashbox.name}`,
          balanceAfter: newBalance,
          createdAt: now,
        });
      }
    }

    // If paid via Cheque (چک پرداختی)
    else if (expense.paymentMethod === 'cheque' && expense.chequeNumber) {
      const fy = await findFiscalYearForDate(now);
      const chequeId = await db.cheques.add({
        type: 'paid',
        chequeNumber: expense.chequeNumber,
        sayadNumber: expense.chequeSayad,
        bankName: expense.chequeBankName || 'حساب جاری فروشگاه',
        bankAccountId: expense.bankAccountId,
        amount: expense.amount,
        issueDate: now,
        dueDate: expense.chequeDueDate ? new Date(expense.chequeDueDate) : now,
        drawerName: 'فروشگاه من',
        recipientName: expense.supplierOrPerson || 'تأمین‌کننده',
        expenseId: expense.id,
        fiscalYearId: fy?.id,
        status: 'pending',
        notes: `چک صادره بابت فاکتور ${expense.title}`,
        createdAt: now,
      });

      await db.financialTransactions.add({
        transactionNumber: txNum,
        type: 'cheque_payment',
        category: 'چک صیادی پرداختی (نزد تأمین‌کننده)',
        amount: expense.amount,
        chequeId: chequeId as number,
        expenseId: expense.id,
        trackingCode: expense.chequeSayad || expense.chequeNumber,
        date: now,
        description: `صدور چک صیادی شماره ${expense.chequeNumber} در وجه ${expense.supplierOrPerson || 'تأمین‌کننده'} بابت ${expense.title}`,
        createdAt: now,
      });
    }

    triggerServerDbSync(100);
  } catch (err) {
    console.error('Error in processExpensePayment:', err);
  }
}

/**
 * Automatically records financial impacts when a salary payment is made.
 */
export async function processSalaryPayment(payment: SalaryPayment): Promise<void> {
  try {
    const now = new Date(payment.paymentDate || new Date());
    const txNum = await generateTransactionNumber();

    if (payment.paymentMethod === 'card' && payment.bankAccountId) {
      const bank = await db.bankAccounts.get(payment.bankAccountId);
      if (bank?.id) {
        const newBalance = (bank.balance || 0) - payment.totalPaid;
        await db.bankAccounts.update(bank.id, { balance: newBalance });

        await db.financialTransactions.add({
          transactionNumber: txNum,
          type: 'salary_payment',
          category: 'حقوق و دستمزد پرسنل',
          amount: payment.totalPaid,
          sourceType: 'bank',
          sourceId: bank.id,
          sourceName: bank.bankName,
          salaryPaymentId: payment.id,
          trackingCode: payment.trackingNumber || undefined,
          date: now,
          description: `پرداخت ${payment.periodMonth} آقای/خانم ${payment.employeeName} از حساب ${bank.bankName}`,
          balanceAfter: newBalance,
          createdAt: now,
        });
      }
    } else if (payment.paymentMethod === 'cash' && payment.cashBoxId) {
      const cashbox = await db.cashBoxes.get(payment.cashBoxId);
      if (cashbox?.id) {
        const newBalance = (cashbox.balance || 0) - payment.totalPaid;
        await db.cashBoxes.update(cashbox.id, { balance: newBalance });

        await db.financialTransactions.add({
          transactionNumber: txNum,
          type: 'salary_payment',
          category: 'حقوق و دستمزد پرسنل',
          amount: payment.totalPaid,
          sourceType: 'cashbox',
          sourceId: cashbox.id,
          sourceName: cashbox.name,
          salaryPaymentId: payment.id,
          trackingCode: payment.trackingNumber || undefined,
          date: now,
          description: `پرداخت نقدی ${payment.periodMonth} آقای/خانم ${payment.employeeName} از ${cashbox.name}`,
          balanceAfter: newBalance,
          createdAt: now,
        });
      }
    }

    triggerServerDbSync(100);
  } catch (err) {
    console.error('Error in processSalaryPayment:', err);
  }
}

/**
 * Transfers funds between accounts/cashboxes (انتقال وجه بین حساب‌ها و صندوق‌ها)
 */
export async function transferFunds(params: {
  sourceType: 'bank' | 'cashbox';
  sourceId: number;
  targetType: 'bank' | 'cashbox';
  targetId: number;
  amount: number;
  date: Date;
  trackingCode?: string;
  description?: string;
}): Promise<void> {
  const { sourceType, sourceId, targetType, targetId, amount, date, trackingCode, description } = params;
  if (amount <= 0) throw new Error('مبلغ انتقال باید بیشتر از صفر باشد.');
  if (sourceType === targetType && sourceId === targetId) throw new Error('حساب مبدأ و مقصد نمی‌توانند یکسان باشند.');
  await assertFiscalYearOpenForDate(date, 'انتقال وجه بین حساب‌ها');

  // Fetch source
  let sourceName = '';
  let sourceBal = 0;
  if (sourceType === 'bank') {
    const b = await db.bankAccounts.get(sourceId);
    if (!b) throw new Error('حساب بانکی مبدأ یافت نشد.');
    sourceName = b.bankName;
    sourceBal = b.balance || 0;
    await db.bankAccounts.update(sourceId, { balance: sourceBal - amount });
  } else {
    const c = await db.cashBoxes.get(sourceId);
    if (!c) throw new Error('صندوق مبدأ یافت نشد.');
    sourceName = c.name;
    sourceBal = c.balance || 0;
    await db.cashBoxes.update(sourceId, { balance: sourceBal - amount });
  }

  // Fetch target
  let targetName = '';
  let targetBal = 0;
  if (targetType === 'bank') {
    const b = await db.bankAccounts.get(targetId);
    if (!b) throw new Error('حساب بانکی مقصد یافت نشد.');
    targetName = b.bankName;
    targetBal = b.balance || 0;
    await db.bankAccounts.update(targetId, { balance: targetBal + amount });
  } else {
    const c = await db.cashBoxes.get(targetId);
    if (!c) throw new Error('صندوق مقصد یافت نشد.');
    targetName = c.name;
    targetBal = c.balance || 0;
    await db.cashBoxes.update(targetId, { balance: targetBal + amount });
  }

  const txNum = await generateTransactionNumber();
  const desc = description?.trim() || `انتقال وجه از ${sourceName} به ${targetName}`;

  await db.financialTransactions.add({
    transactionNumber: txNum,
    type: 'transfer',
    category: 'انتقال بین حساب‌ها',
    amount,
    sourceType,
    sourceId,
    sourceName,
    targetType,
    targetId,
    targetName,
    trackingCode: trackingCode?.trim() || undefined,
    date,
    description: desc,
    balanceAfter: targetBal + amount,
    createdAt: new Date(),
  });

  triggerServerDbSync(100);
}

/**
 * Manual deposit or withdrawal (واریز یا برداشت دستی متفرقه)
 */
export async function manualDepositOrWithdrawal(params: {
  action: 'deposit' | 'withdrawal';
  accountType: 'bank' | 'cashbox';
  accountId: number;
  amount: number;
  category: string;
  date: Date;
  trackingCode?: string;
  description: string;
}): Promise<void> {
  const { action, accountType, accountId, amount, category, date, trackingCode, description } = params;
  if (amount <= 0) throw new Error('مبلغ باید بیشتر از صفر باشد.');
  await assertFiscalYearOpenForDate(date, 'ثبت واریز یا برداشت دستی');

  let accountName = '';
  let newBalance = 0;

  if (accountType === 'bank') {
    const b = await db.bankAccounts.get(accountId);
    if (!b) throw new Error('حساب بانکی یافت نشد.');
    accountName = b.bankName;
    newBalance = action === 'deposit' ? (b.balance || 0) + amount : (b.balance || 0) - amount;
    await db.bankAccounts.update(accountId, { balance: newBalance });
  } else {
    const c = await db.cashBoxes.get(accountId);
    if (!c) throw new Error('صندوق یافت نشد.');
    accountName = c.name;
    newBalance = action === 'deposit' ? (c.balance || 0) + amount : (c.balance || 0) - amount;
    await db.cashBoxes.update(accountId, { balance: newBalance });
  }

  const txNum = await generateTransactionNumber();

  await db.financialTransactions.add({
    transactionNumber: txNum,
    type: action === 'deposit' ? 'deposit_manual' : 'withdrawal_manual',
    category: category || (action === 'deposit' ? 'واریز متفرقه' : 'برداشت متفرقه'),
    amount,
    ...(action === 'deposit'
      ? { targetType: accountType, targetId: accountId, targetName: accountName }
      : { sourceType: accountType, sourceId: accountId, sourceName: accountName }),
    trackingCode: trackingCode?.trim() || undefined,
    date,
    description: description.trim() || `${action === 'deposit' ? 'واریز به' : 'برداشت از'} ${accountName}`,
    balanceAfter: newBalance,
    createdAt: new Date(),
  });

  triggerServerDbSync(100);
}

/**
 * Changes status of a cheque and performs corresponding accounting adjustments
 * E.g., when a received cheque is cleared ('cleared'), it credits the bank account!
 * When an issued cheque is cleared, it debits the bank account!
 */
export async function updateChequeStatus(
  chequeId: number,
  newStatus: Cheque['status'],
  targetBankAccountId?: number,
  actionDate?: Date
): Promise<void> {
  const cheque = await db.cheques.get(chequeId);
  if (!cheque) throw new Error('چک مورد نظر یافت نشد.');

  const prevStatus = cheque.status;
  if (prevStatus === newStatus) return;

  const now = actionDate ? new Date(actionDate) : new Date();
  const actionFy = await assertFiscalYearOpenForDate(now, 'تغییر وضعیت چک');
  const bankId = targetBankAccountId || cheque.bankAccountId;
  let bankNameForJournal = cheque.bankName;

  // Case 1: Received cheque changed to CLEARED (وصول چک دریافتی به حساب بانکی)
  if (cheque.type === 'received' && newStatus === 'cleared' && prevStatus !== 'cleared') {
    if (!bankId) throw new Error('لطفا حساب بانکی مقصد جهت واریز وجه چک را انتخاب کنید.');
    const bank = await db.bankAccounts.get(bankId);
    if (!bank) throw new Error('حساب بانکی مقصد یافت نشد.');
    bankNameForJournal = bank.bankName;

    const newBal = (bank.balance || 0) + cheque.amount;
    await db.bankAccounts.update(bank.id!, { balance: newBal });

    const txNum = await generateTransactionNumber();
    await db.financialTransactions.add({
      transactionNumber: txNum,
      type: 'cheque_deposit',
      category: 'وصول چک صیادی',
      amount: cheque.amount,
      targetType: 'bank',
      targetId: bank.id,
      targetName: bank.bankName,
      chequeId: cheque.id,
      orderId: cheque.orderId,
      trackingCode: cheque.sayadNumber || cheque.chequeNumber,
      date: now,
      description: `وصول چک شماره ${cheque.chequeNumber} (صادرکننده: ${cheque.drawerName}) به حساب ${bank.bankName}`,
      balanceAfter: newBal,
      createdAt: now,
    });
  }

  // Case 2: Issued cheque changed to CLEARED (پاس شدن چک پرداختی از حساب بانکی)
  if (cheque.type === 'paid' && newStatus === 'cleared' && prevStatus !== 'cleared') {
    if (!bankId) throw new Error('لطفا حساب بانکی جهت کسر وجه چک را مشخص کنید.');
    const bank = await db.bankAccounts.get(bankId);
    if (!bank) throw new Error('حساب بانکی یافت نشد.');
    bankNameForJournal = bank.bankName;

    const newBal = (bank.balance || 0) - cheque.amount;
    await db.bankAccounts.update(bank.id!, { balance: newBal });

    const txNum = await generateTransactionNumber();
    await db.financialTransactions.add({
      transactionNumber: txNum,
      type: 'cheque_payment',
      category: 'پاس شدن چک صیادی',
      amount: cheque.amount,
      sourceType: 'bank',
      sourceId: bank.id,
      sourceName: bank.bankName,
      chequeId: cheque.id,
      expenseId: cheque.expenseId,
      trackingCode: cheque.sayadNumber || cheque.chequeNumber,
      date: now,
      description: `پاس شدن چک شماره ${cheque.chequeNumber} در وجه ${cheque.recipientName || 'تأمین‌کننده'} از حساب ${bank.bankName}`,
      balanceAfter: newBal,
      createdAt: now,
    });
  }

  const prevCarried = Array.isArray(cheque.carriedFiscalYearIds) ? cheque.carriedFiscalYearIds : [];
  const nextCarried =
    actionFy?.id && cheque.fiscalYearId && Number(cheque.fiscalYearId) !== Number(actionFy.id) && !prevCarried.includes(actionFy.id)
      ? [...prevCarried, actionFy.id]
      : cheque.carriedFiscalYearIds;

  await db.cheques.update(chequeId, {
    status: newStatus,
    clearedDate: newStatus === 'cleared' ? now : undefined,
    bankAccountId: bankId,
    carriedFiscalYearIds: nextCarried,
  });

  if (newStatus === 'cleared') {
    const updated = await db.cheques.get(chequeId);
    if (updated) {
      await recordChequeJournalEntry(
        { ...updated, bankName: bankNameForJournal || updated.bankName },
        'cleared',
        { fromStatus: prevStatus, eventDate: now }
      );
    }
  }

  triggerServerDbSync(100);
}

/**
 * Endorse / Transfer a received cheque to a vendor or third-party (خرج کردن چک)
 */
export async function transferReceivedCheque(params: {
  chequeId: number;
  transferredTo: string;
  transferredDate: Date;
  notes?: string;
}): Promise<void> {
  const cheque = await db.cheques.get(params.chequeId);
  if (!cheque) throw new Error('چک مورد نظر یافت نشد.');
  if (cheque.type !== 'received') throw new Error('فقط چک‌های دریافتی قابل خرج و واگذاری به غیر هستند.');
  if (cheque.status !== 'pending') throw new Error('تنها چک‌های در جریان وصول (نزد صندوق) قابل واگذاری هستند.');
  if (!params.transferredTo.trim()) throw new Error('لطفاً نام شخص یا تأمین‌کننده دریافت‌کننده چک را مشخص کنید.');

  const prevStatus = cheque.status;
  const actionFy = await assertFiscalYearOpenForDate(params.transferredDate, 'خرج و واگذاری چک');
  const txNum = await generateTransactionNumber();

  await db.financialTransactions.add({
    transactionNumber: txNum,
    type: 'cheque_transfer',
    category: 'خرج چک دریافتی',
    amount: cheque.amount,
    sourceType: 'other',
    sourceName: `صندوق چک (صادرکننده: ${cheque.drawerName})`,
    targetType: 'supplier',
    targetName: params.transferredTo.trim(),
    chequeId: cheque.id,
    trackingCode: cheque.sayadNumber || cheque.chequeNumber,
    date: params.transferredDate,
    description: `خرج و واگذاری چک دریافتی شماره ${cheque.chequeNumber} (${cheque.bankName}) به ${params.transferredTo.trim()}${params.notes ? ` - ${params.notes}` : ''}`,
    createdAt: new Date(),
  });

  const prevCarried = Array.isArray(cheque.carriedFiscalYearIds) ? cheque.carriedFiscalYearIds : [];
  const nextCarried =
    actionFy?.id && cheque.fiscalYearId && Number(cheque.fiscalYearId) !== Number(actionFy.id) && !prevCarried.includes(actionFy.id)
      ? [...prevCarried, actionFy.id]
      : cheque.carriedFiscalYearIds;

  await db.cheques.update(params.chequeId, {
    status: 'transferred',
    transferredTo: params.transferredTo.trim(),
    transferredDate: params.transferredDate,
    carriedFiscalYearIds: nextCarried,
    notes: params.notes ? `${cheque.notes || ''} | واگذار شد به ${params.transferredTo.trim()}: ${params.notes}`.trim() : cheque.notes,
  });

  const updated = await db.cheques.get(params.chequeId);
  if (updated) {
    await recordChequeJournalEntry(updated, 'transferred', {
      fromStatus: prevStatus,
      eventDate: params.transferredDate
    });
  }

  triggerServerDbSync(100);
}

/**
 * Marks a cheque as bounced (برگشت چک صیادی)
 */
export async function bounceCheque(params: {
  chequeId: number;
  bounceReason: string;
  bounceDate: Date;
  certificateNumber?: string;
  notes?: string;
}): Promise<void> {
  const cheque = await db.cheques.get(params.chequeId);
  if (!cheque) throw new Error('چک مورد نظر یافت نشد.');

  const prevStatus = cheque.status;
  const now = params.bounceDate || new Date();
  const actionFy = await assertFiscalYearOpenForDate(now, 'ثبت برگشت چک');

  // If this cheque was previously marked as cleared in a bank, reverse the balance!
  if (prevStatus === 'cleared') {
    if (cheque.type === 'received' && cheque.bankAccountId) {
      const bank = await db.bankAccounts.get(cheque.bankAccountId);
      if (bank?.id) {
        const revBal = (bank.balance || 0) - cheque.amount;
        await db.bankAccounts.update(bank.id, { balance: revBal });
      }
    } else if (cheque.type === 'paid' && cheque.bankAccountId) {
      const bank = await db.bankAccounts.get(cheque.bankAccountId);
      if (bank?.id) {
        const revBal = (bank.balance || 0) + cheque.amount;
        await db.bankAccounts.update(bank.id, { balance: revBal });
      }
    }
  }

  const txNum = await generateTransactionNumber();

  await db.financialTransactions.add({
    transactionNumber: txNum,
    type: 'cheque_bounce',
    category: 'برگشت چک صیادی',
    amount: cheque.amount,
    sourceType: cheque.type === 'received' ? 'customer' : 'bank',
    sourceName: cheque.type === 'received' ? cheque.drawerName : cheque.bankName,
    targetType: cheque.type === 'received' ? 'other' : 'supplier',
    targetName: cheque.type === 'received' ? 'چک‌های برگشتی' : (cheque.recipientName || 'تأمین‌کننده'),
    chequeId: cheque.id,
    trackingCode: params.certificateNumber || cheque.sayadNumber || cheque.chequeNumber,
    date: now,
    description: `برگشت چک شماره ${cheque.chequeNumber} (${cheque.bankName}) - علت: ${params.bounceReason}${params.certificateNumber ? ` - گواهی عدم پرداخت: ${params.certificateNumber}` : ''}${params.notes ? ` - ${params.notes}` : ''}`,
    createdAt: new Date(),
  });

  const prevCarried = Array.isArray(cheque.carriedFiscalYearIds) ? cheque.carriedFiscalYearIds : [];
  const nextCarried =
    actionFy?.id && cheque.fiscalYearId && Number(cheque.fiscalYearId) !== Number(actionFy.id) && !prevCarried.includes(actionFy.id)
      ? [...prevCarried, actionFy.id]
      : cheque.carriedFiscalYearIds;

  await db.cheques.update(params.chequeId, {
    status: 'bounced',
    bounceReason: params.bounceReason,
    bounceDate: now,
    certificateNumber: params.certificateNumber,
    carriedFiscalYearIds: nextCarried,
  });

  const updated = await db.cheques.get(params.chequeId);
  if (updated) {
    await recordChequeJournalEntry(updated, 'bounced', {
      fromStatus: prevStatus,
      eventDate: now
    });
  }

  triggerServerDbSync(100);
}

/**
 * Direct receipt or payment to/from a party (دریافت یا پرداخت وجه طرف‌حساب)
 */
export async function recordPartySettlement(params: {
  direction: 'receipt' | 'payment';
  partyName: string;
  amount: number;
  paymentMethod: 'card' | 'cash';
  bankAccountId?: number;
  cashBoxId?: number;
  date: Date;
  trackingCode?: string;
  description?: string;
}): Promise<void> {
  const { direction, partyName, amount, paymentMethod, bankAccountId, cashBoxId, date, trackingCode, description } = params;
  if (amount <= 0) throw new Error('مبلغ باید بیشتر از صفر باشد.');
  if (!partyName.trim()) throw new Error('نام طرف‌حساب الزامی است.');
  await assertFiscalYearOpenForDate(date, 'ثبت تسویه طرف‌حساب');

  let accountName = '';
  let balanceAfter = 0;

  if (paymentMethod === 'card') {
    if (!bankAccountId) throw new Error('لطفاً حساب بانکی را انتخاب کنید.');
    const bank = await db.bankAccounts.get(bankAccountId);
    if (!bank) throw new Error('حساب بانکی یافت نشد.');
    accountName = bank.bankName;
    const newBal = direction === 'receipt' ? (bank.balance || 0) + amount : (bank.balance || 0) - amount;
    balanceAfter = newBal;
    await db.bankAccounts.update(bank.id!, { balance: newBal });
  } else {
    if (!cashBoxId) throw new Error('لطفاً صندوق نقدی را انتخاب کنید.');
    const cash = await db.cashBoxes.get(cashBoxId);
    if (!cash) throw new Error('صندوق یافت نشد.');
    accountName = cash.name;
    const newBal = direction === 'receipt' ? (cash.balance || 0) + amount : (cash.balance || 0) - amount;
    balanceAfter = newBal;
    await db.cashBoxes.update(cash.id!, { balance: newBal });
  }

  const txNum = await generateTransactionNumber();

  await db.financialTransactions.add({
    transactionNumber: txNum,
    type: 'party_settlement',
    category: direction === 'receipt' ? 'دریافت وجه از طرف‌حساب' : 'پرداخت وجه به طرف‌حساب',
    amount,
    sourceType: direction === 'receipt' ? 'customer' : (paymentMethod === 'card' ? 'bank' : 'cashbox'),
    sourceName: direction === 'receipt' ? partyName.trim() : accountName,
    targetType: direction === 'receipt' ? (paymentMethod === 'card' ? 'bank' : 'cashbox') : 'supplier',
    targetName: direction === 'receipt' ? accountName : partyName.trim(),
    trackingCode: trackingCode?.trim() || undefined,
    date,
    description: description?.trim() || (direction === 'receipt' 
      ? `دریافت وجه از ${partyName.trim()} به ${accountName}` 
      : `پرداخت وجه به ${partyName.trim()} از ${accountName}`),
    balanceAfter,
    createdAt: new Date(),
  });

  triggerServerDbSync(100);
}

/**
 * Reverses all financial transactions and cheques associated with a sales order (before edit or delete).
 */
export async function reverseOrderPayment(orderId: number): Promise<void> {
  try {
    const txs = await db.financialTransactions.where('orderId').equals(orderId).toArray();
    for (const tx of txs) {
      if (tx.targetType === 'bank' && tx.targetId) {
        const bank = await db.bankAccounts.get(tx.targetId);
        if (bank?.id) {
          await db.bankAccounts.update(bank.id, { balance: (bank.balance || 0) - (tx.amount || 0) });
        }
      } else if (tx.targetType === 'cashbox' && tx.targetId) {
        const cash = await db.cashBoxes.get(tx.targetId);
        if (cash?.id) {
          await db.cashBoxes.update(cash.id, { balance: (cash.balance || 0) - (tx.amount || 0) });
        }
      }
      if (tx.id) {
        await db.financialTransactions.delete(tx.id);
      }
    }

    const orderCheques = await db.cheques.where('orderId').equals(orderId).toArray();
    for (const chq of orderCheques) {
      if (chq.id) {
        // Delete any other financial transactions linked to this cheque (if not already deleted above)
        const chqTxs = await db.financialTransactions.where('chequeId').equals(chq.id).toArray();
        for (const ctx of chqTxs) {
          if (ctx.targetType === 'bank' && ctx.targetId) {
            const bank = await db.bankAccounts.get(ctx.targetId);
            if (bank?.id) {
              await db.bankAccounts.update(bank.id, { balance: (bank.balance || 0) - (ctx.amount || 0) });
            }
          }
          if (ctx.id) await db.financialTransactions.delete(ctx.id);
        }
        await db.cheques.delete(chq.id);
      }
    }

    // Reverse any Customer Club wallet transactions (purchase_deduction, cashback, credit_purchase) linked to this orderId
    const walletTxs = await db.customerWalletTransactions.where('orderId').equals(orderId).toArray();
    for (const wtx of walletTxs) {
      if (wtx.customerId) {
        const cust = await db.customers.get(wtx.customerId);
        if (cust?.id) {
          if (wtx.type === 'purchase_deduction') {
            await db.customers.update(cust.id, { walletBalance: (cust.walletBalance || 0) + (wtx.amount || 0) });
          } else if (wtx.type === 'cashback') {
            await db.customers.update(cust.id, { walletBalance: Math.max(0, (cust.walletBalance || 0) - (wtx.amount || 0)) });
          }
        }
      }
      if (wtx.id) {
        await db.customerWalletTransactions.delete(wtx.id);
      }
    }

    // Reverse Loyalty Points earned on this order
    const existingOrder = await db.orders.get(orderId);
    if (existingOrder && (existingOrder.total || 0) > 0) {
      let clubMember = existingOrder.customerId ? await db.customers.get(existingOrder.customerId) : undefined;
      if (!clubMember && existingOrder.customerPhone?.trim()) {
        clubMember = await db.customers.where('phone').equals(existingOrder.customerPhone.trim()).first();
      }
      if (!clubMember && existingOrder.customerSubscriptionCode?.trim()) {
        clubMember = await db.customers.where('subscriptionCode').equals(existingOrder.customerSubscriptionCode.trim()).first();
      }
      if (clubMember?.id) {
        const accountingOrderTotal = posToAccountingAmount(existingOrder.total || 0, existingOrder.currencyUnit);
        const pointStep = getCurrencyUnit() === 'rial' ? 1000000 : 100000;
        const prevEarnedPoints = Math.max(1, Math.floor(accountingOrderTotal / pointStep));
        await db.customers.update(clubMember.id, {
          loyaltyPoints: Math.max(0, (clubMember.loyaltyPoints || 0) - prevEarnedPoints),
        });
      }
    }

    triggerServerDbSync(100);
  } catch (err) {
    console.error('Error in reverseOrderPayment:', err);
  }
}

/**
 * Reverses all financial transactions and cheques associated with an expense/purchase invoice (before edit or delete).
 */
export async function reverseExpensePayment(expenseId: number): Promise<void> {
  try {
    const txs = await db.financialTransactions.where('expenseId').equals(expenseId).toArray();
    for (const tx of txs) {
      if (tx.sourceType === 'bank' && tx.sourceId) {
        const bank = await db.bankAccounts.get(tx.sourceId);
        if (bank?.id) {
          await db.bankAccounts.update(bank.id, { balance: (bank.balance || 0) + (tx.amount || 0) });
        }
      } else if (tx.sourceType === 'cashbox' && tx.sourceId) {
        const cash = await db.cashBoxes.get(tx.sourceId);
        if (cash?.id) {
          await db.cashBoxes.update(cash.id, { balance: (cash.balance || 0) + (tx.amount || 0) });
        }
      }
      if (tx.id) {
        await db.financialTransactions.delete(tx.id);
      }
    }

    const expCheques = await db.cheques.where('expenseId').equals(expenseId).toArray();
    for (const chq of expCheques) {
      if (chq.id) {
        const chqTxs = await db.financialTransactions.where('chequeId').equals(chq.id).toArray();
        for (const ctx of chqTxs) {
          if (ctx.sourceType === 'bank' && ctx.sourceId) {
            const bank = await db.bankAccounts.get(ctx.sourceId);
            if (bank?.id) {
              await db.bankAccounts.update(bank.id, { balance: (bank.balance || 0) + (ctx.amount || 0) });
            }
          }
          if (ctx.id) await db.financialTransactions.delete(ctx.id);
        }
        await db.cheques.delete(chq.id);
      }
    }

    triggerServerDbSync(100);
  } catch (err) {
    console.error('Error in reverseExpensePayment:', err);
  }
}

/**
 * Reverses financial transactions associated with a salary payment (before edit or delete).
 */
export async function reverseSalaryPayment(salaryPaymentId: number): Promise<void> {
  try {
    const txs = await db.financialTransactions.where('salaryPaymentId').equals(salaryPaymentId).toArray();
    for (const tx of txs) {
      if (tx.sourceType === 'bank' && tx.sourceId) {
        const bank = await db.bankAccounts.get(tx.sourceId);
        if (bank?.id) {
          await db.bankAccounts.update(bank.id, { balance: (bank.balance || 0) + (tx.amount || 0) });
        }
      } else if (tx.sourceType === 'cashbox' && tx.sourceId) {
        const cash = await db.cashBoxes.get(tx.sourceId);
        if (cash?.id) {
          await db.cashBoxes.update(cash.id, { balance: (cash.balance || 0) + (tx.amount || 0) });
        }
      }
      if (tx.id) {
        await db.financialTransactions.delete(tx.id);
      }
    }
    triggerServerDbSync(100);
  } catch (err) {
    console.error('Error in reverseSalaryPayment:', err);
  }
}

/**
 * Reverses a single financial transaction and restores bank/cashbox balances.
 */
export async function reverseFinancialTransaction(txId: number): Promise<void> {
  const tx = await db.financialTransactions.get(txId);
  if (!tx) return;
  await assertFiscalYearOpenForDate(tx.date, 'حذف و برگشت تراکنش بانکی/صندوق');

  const amt = tx.amount || 0;

  if (tx.sourceType === 'bank' && tx.sourceId) {
    const bank = await db.bankAccounts.get(tx.sourceId);
    if (bank?.id) {
      await db.bankAccounts.update(bank.id, { balance: (bank.balance || 0) + amt });
    }
  } else if (tx.sourceType === 'cashbox' && tx.sourceId) {
    const cash = await db.cashBoxes.get(tx.sourceId);
    if (cash?.id) {
      await db.cashBoxes.update(cash.id, { balance: (cash.balance || 0) + amt });
    }
  }

  if (tx.targetType === 'bank' && tx.targetId) {
    const bank = await db.bankAccounts.get(tx.targetId);
    if (bank?.id) {
      await db.bankAccounts.update(bank.id, { balance: (bank.balance || 0) - amt });
    }
  } else if (tx.targetType === 'cashbox' && tx.targetId) {
    const cash = await db.cashBoxes.get(tx.targetId);
    if (cash?.id) {
      await db.cashBoxes.update(cash.id, { balance: (cash.balance || 0) - amt });
    }
  }

  await db.financialTransactions.delete(txId);
  triggerServerDbSync(100);
}

/**
 * Updates a financial transaction and adjusts bank/cashbox balances for the amount difference.
 */
export async function updateFinancialTransaction(
  txId: number,
  updates: {
    amount: number;
    date: Date;
    description: string;
    category?: string;
    trackingCode?: string;
  }
): Promise<void> {
  const tx = await db.financialTransactions.get(txId);
  if (!tx) throw new Error('تراکنش مورد نظر یافت نشد.');
  if (updates.amount <= 0) throw new Error('مبلغ تراکنش باید بیشتر از صفر باشد.');
  await assertFiscalYearOpenForDate(tx.date, 'ویرایش تراکنش بانکی/صندوق');
  await assertFiscalYearOpenForDate(updates.date, 'انتقال تاریخ تراکنش');

  const diff = updates.amount - (tx.amount || 0);
  let newBalanceAfter = tx.balanceAfter;

  if (diff !== 0) {
    if (tx.sourceType === 'bank' && tx.sourceId) {
      const bank = await db.bankAccounts.get(tx.sourceId);
      if (bank?.id) {
        const nb = (bank.balance || 0) - diff;
        await db.bankAccounts.update(bank.id, { balance: nb });
        newBalanceAfter = nb;
      }
    } else if (tx.sourceType === 'cashbox' && tx.sourceId) {
      const cash = await db.cashBoxes.get(tx.sourceId);
      if (cash?.id) {
        const nb = (cash.balance || 0) - diff;
        await db.cashBoxes.update(cash.id, { balance: nb });
        newBalanceAfter = nb;
      }
    }

    if (tx.targetType === 'bank' && tx.targetId) {
      const bank = await db.bankAccounts.get(tx.targetId);
      if (bank?.id) {
        const nb = (bank.balance || 0) + diff;
        await db.bankAccounts.update(bank.id, { balance: nb });
        newBalanceAfter = nb;
      }
    } else if (tx.targetType === 'cashbox' && tx.targetId) {
      const cash = await db.cashBoxes.get(tx.targetId);
      if (cash?.id) {
        const nb = (cash.balance || 0) + diff;
        await db.cashBoxes.update(cash.id, { balance: nb });
        newBalanceAfter = nb;
      }
    }
  }

  await db.financialTransactions.update(txId, {
    amount: updates.amount,
    date: updates.date,
    description: updates.description.trim(),
    category: updates.category ?? tx.category,
    trackingCode: updates.trackingCode !== undefined ? (updates.trackingCode.trim() || undefined) : tx.trackingCode,
    balanceAfter: newBalanceAfter,
  });

  triggerServerDbSync(100);
}

/**
 * Top up (charge) a customer's wallet in Customer Club via Bank/POS or CashBox.
 * Also posts double-entry accounting journal entry (Debit Bank/Cash, Credit 3301 Prepayments/Wallet).
 */
export async function topUpCustomerWallet(params: {
  customerId: number;
  amount: number;
  paymentMethod: 'card' | 'cash';
  bankAccountId?: number;
  cashBoxId?: number;
  trackingCode?: string;
  description?: string;
  date?: Date;
}): Promise<number> {
  const { customerId, amount, paymentMethod, bankAccountId, cashBoxId, trackingCode, description } = params;
  if (!amount || amount <= 0) throw new Error('مبلغ شارژ کیف پول باید بیشتر از صفر باشد.');

  const customer = await db.customers.get(customerId);
  if (!customer || !customer.id) throw new Error('مشتری مورد نظر در باشگاه مشتریان یافت نشد.');

  const now = params.date || new Date();
  const topupFy = await assertFiscalYearOpenForDate(now, 'شارژ کیف پول باشگاه مشتریان');
  let targetAccountName = '';
  let bankOrCashBalanceAfter = 0;

  if (paymentMethod === 'card') {
    const bank = bankAccountId
      ? await db.bankAccounts.get(bankAccountId)
      : (await db.bankAccounts.filter(b => b.isActive && b.isDefaultPos).first() || await db.bankAccounts.filter(b => b.isActive).first());
    if (!bank || !bank.id) throw new Error('حساب بانکی / کارتخوان فعالی یافت نشد.');
    targetAccountName = bank.bankName;
    bankOrCashBalanceAfter = (bank.balance || 0) + amount;
    await db.bankAccounts.update(bank.id, { balance: bankOrCashBalanceAfter });
  } else {
    const cash = cashBoxId
      ? await db.cashBoxes.get(cashBoxId)
      : (await db.cashBoxes.filter(c => c.isActive && c.isDefault).first() || await db.cashBoxes.filter(c => c.isActive).first());
    if (!cash || !cash.id) throw new Error('صندوق نقدی فعالی یافت نشد.');
    targetAccountName = cash.name;
    bankOrCashBalanceAfter = (cash.balance || 0) + amount;
    await db.cashBoxes.update(cash.id, { balance: bankOrCashBalanceAfter });
  }

  const newWalletBalance = (customer.walletBalance || 0) + amount;
  await db.customers.update(customer.id, { walletBalance: newWalletBalance });

  const txNum = await generateTransactionNumber();
  const descText = description?.trim() || `شارژ کیف پول باشگاه مشتریان (${customer.name || customer.phone} - کد اشتراک: ${customer.subscriptionCode || '-'}) از طریق ${targetAccountName}`;

  await db.customerWalletTransactions.add({
    customerId: customer.id,
    customerPhone: customer.phone,
    customerName: customer.name,
    type: 'topup',
    amount,
    walletBalanceAfter: newWalletBalance,
    paymentMethod,
    bankAccountId: paymentMethod === 'card' ? bankAccountId : undefined,
    bankAccountName: paymentMethod === 'card' ? targetAccountName : undefined,
    cashBoxId: paymentMethod === 'cash' ? cashBoxId : undefined,
    cashBoxName: paymentMethod === 'cash' ? targetAccountName : undefined,
    trackingCode: trackingCode?.trim() || txNum,
    description: descText,
    date: now,
    createdAt: now,
  });

  await db.financialTransactions.add({
    transactionNumber: txNum,
    type: 'wallet_topup',
    category: 'شارژ کیف پول باشگاه مشتریان',
    amount,
    sourceType: 'customer',
    sourceId: customer.id,
    sourceName: customer.name || customer.phone,
    targetType: paymentMethod === 'card' ? 'bank' : 'cashbox',
    targetId: paymentMethod === 'card' ? bankAccountId : cashBoxId,
    targetName: targetAccountName,
    customerId: customer.id,
    trackingCode: trackingCode?.trim() || txNum,
    date: now,
    description: descText,
    balanceAfter: bankOrCashBalanceAfter,
    createdAt: now,
  });

  // Double-entry Journal Entry: Debit Bank (1002) or Cash (1001), Credit Customer Prepayments/Wallet (3301)
  try {
    const lastEntry = await db.journalEntries.orderBy('entryNumber').last();
    const entryNumber = lastEntry ? lastEntry.entryNumber + 1 : 1;
    await db.journalEntries.add({
      entryNumber,
      date: now,
      description: descText,
      status: 'permanent',
      referenceType: 'settlement',
      referenceId: customer.id,
      fiscalYearId: topupFy?.id,
      entryNature: 'normal',
      createdBy: 'باشگاه مشتریان',
      totalDebit: amount,
      totalCredit: amount,
      lines: [
        {
          id: `line_1_${Date.now()}`,
          accountCode: paymentMethod === 'card' ? '1002' : '1001',
          accountName: paymentMethod === 'card' ? 'حساب‌های بانکی و پوز' : 'صندوق‌های فروشگاه و سالن',
          debit: amount,
          credit: 0,
          description: `دریافت وجه شارژ کیف پول ${customer.name || customer.phone}`,
          detailName: targetAccountName
        },
        {
          id: `line_2_${Date.now()}`,
          accountCode: '3301',
          accountName: 'پیش‌دریافت سفارشات و بیعانه',
          debit: 0,
          credit: amount,
          description: `اعتبار کیف پول باشگاه مشتریان (${customer.name || customer.phone})`,
          detailName: customer.name || customer.phone
        }
      ],
      createdAt: now
    });
  } catch (e) {
    console.error('Failed to record journal entry for wallet topup:', e);
  }

  triggerServerDbSync(100);
  return newWalletBalance;
}

/**
 * Settle a customer's credit (on-account / نسیه) balance via Card, Cash, or deducting from their Customer Wallet.
 */
export async function settleCustomerCreditDebt(params: {
  customerId: number;
  amount: number;
  paymentMethod: 'card' | 'cash' | 'wallet';
  bankAccountId?: number;
  cashBoxId?: number;
  trackingCode?: string;
  description?: string;
  date?: Date;
}): Promise<void> {
  const { customerId, amount, paymentMethod, bankAccountId, cashBoxId, trackingCode, description } = params;
  if (!amount || amount <= 0) throw new Error('مبلغ تسویه باید بیشتر از صفر باشد.');

  const customer = await db.customers.get(customerId);
  if (!customer || !customer.id) throw new Error('مشتری یافت نشد.');

  const now = params.date || new Date();
  const settleFy = await assertFiscalYearOpenForDate(now, 'تسویه بدهی نسیه مشتری');
  const txNum = await generateTransactionNumber();
  let targetAccountName = '';
  let newWalletBalance = customer.walletBalance || 0;

  if (paymentMethod === 'wallet') {
    if ((customer.walletBalance || 0) < amount) {
      throw new Error('موجودی کیف پول مشتری برای تسویه این مبلغ کافی نیست.');
    }
    newWalletBalance = (customer.walletBalance || 0) - amount;
    await db.customers.update(customer.id, { walletBalance: newWalletBalance });
    targetAccountName = 'کیف پول باشگاه مشتریان';
  } else if (paymentMethod === 'card') {
    const bank = bankAccountId
      ? await db.bankAccounts.get(bankAccountId)
      : (await db.bankAccounts.filter(b => b.isActive && b.isDefaultPos).first() || await db.bankAccounts.filter(b => b.isActive).first());
    if (!bank || !bank.id) throw new Error('حساب بانکی یافت نشد.');
    targetAccountName = bank.bankName;
    await db.bankAccounts.update(bank.id, { balance: (bank.balance || 0) + amount });
  } else {
    const cash = cashBoxId
      ? await db.cashBoxes.get(cashBoxId)
      : (await db.cashBoxes.filter(c => c.isActive && c.isDefault).first() || await db.cashBoxes.filter(c => c.isActive).first());
    if (!cash || !cash.id) throw new Error('صندوق نقدی یافت نشد.');
    targetAccountName = cash.name;
    await db.cashBoxes.update(cash.id, { balance: (cash.balance || 0) + amount });
  }

  const descText = description?.trim() || `تسویه بدهی نسیه مشتری (${customer.name || customer.phone}) از طریق ${targetAccountName}`;

  await db.customerWalletTransactions.add({
    customerId: customer.id,
    customerPhone: customer.phone,
    customerName: customer.name,
    type: 'credit_settlement',
    amount,
    walletBalanceAfter: newWalletBalance,
    paymentMethod,
    bankAccountId: paymentMethod === 'card' ? bankAccountId : undefined,
    bankAccountName: paymentMethod === 'card' ? targetAccountName : undefined,
    cashBoxId: paymentMethod === 'cash' ? cashBoxId : undefined,
    cashBoxName: paymentMethod === 'cash' ? targetAccountName : undefined,
    trackingCode: trackingCode?.trim() || txNum,
    description: descText,
    date: now,
    createdAt: now,
  });

  await db.financialTransactions.add({
    transactionNumber: txNum,
    type: 'party_settlement',
    category: 'تسویه حساب نسیه مشتری باشگاه',
    amount,
    sourceType: 'customer',
    sourceId: customer.id,
    sourceName: customer.name || customer.phone,
    targetType: paymentMethod === 'card' ? 'bank' : (paymentMethod === 'cash' ? 'cashbox' : 'customer'),
    targetId: paymentMethod === 'card' ? bankAccountId : (paymentMethod === 'cash' ? cashBoxId : customer.id),
    targetName: targetAccountName,
    customerId: customer.id,
    trackingCode: trackingCode?.trim() || txNum,
    date: now,
    description: descText,
    createdAt: now,
  });

  // Double-entry Journal Entry: Debit Bank (1002) / Cash (1001) / Wallet (3301), Credit Accounts Receivable (1201)
  try {
    const lastEntry = await db.journalEntries.orderBy('entryNumber').last();
    const entryNumber = lastEntry ? lastEntry.entryNumber + 1 : 1;
    const debitCode = paymentMethod === 'card' ? '1002' : (paymentMethod === 'cash' ? '1001' : '3301');
    const debitName = paymentMethod === 'card' ? 'حساب‌های بانکی و پوز' : (paymentMethod === 'cash' ? 'صندوق‌های فروشگاه و سالن' : 'پیش‌دریافت سفارشات و بیعانه');

    await db.journalEntries.add({
      entryNumber,
      date: now,
      description: descText,
      status: 'permanent',
      referenceType: 'settlement',
      referenceId: customer.id,
      fiscalYearId: settleFy?.id,
      entryNature: 'normal',
      createdBy: 'باشگاه مشتریان',
      totalDebit: amount,
      totalCredit: amount,
      lines: [
        {
          id: `line_1_${Date.now()}`,
          accountCode: debitCode,
          accountName: debitName,
          debit: amount,
          credit: 0,
          description: descText,
          detailName: targetAccountName
        },
        {
          id: `line_2_${Date.now()}`,
          accountCode: '1201',
          accountName: 'بستانکاری و مطالبات از خریداران و مشتریان',
          debit: 0,
          credit: amount,
          description: `کسر بدهی نسیه مشتری (${customer.name || customer.phone})`,
          detailName: customer.name || customer.phone
        }
      ],
      createdAt: now
    });
  } catch (e) {
    console.error('Failed to record journal entry for customer credit settlement:', e);
  }

  triggerServerDbSync(100);
}


