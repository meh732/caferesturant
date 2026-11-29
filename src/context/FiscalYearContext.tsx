import React, { createContext, useContext, useState, useEffect, useCallback, useMemo } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, FiscalYear } from '../lib/db';
import {
  ensureDefaultFiscalYears,
  setActiveFiscalYear,
  getCachedActiveFiscalYearId,
  setCachedActiveFiscalYearId,
  isDateInFiscalYear
} from '../lib/fiscalYearService';

interface FiscalYearContextType {
  fiscalYears: FiscalYear[];
  activeFiscalYear: FiscalYear | null;
  activeFiscalYearId: number | undefined;
  isClosedYear: boolean;
  isLoading: boolean;
  setActiveFiscalYearById: (fiscalYearId: number) => Promise<void>;
  refreshFiscalYears: () => Promise<void>;
}

const FiscalYearContext = createContext<FiscalYearContextType | undefined>(undefined);

export const FiscalYearProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [cachedId, setCachedId] = useState<number | null>(() => getCachedActiveFiscalYearId());
  const [isLoading, setIsLoading] = useState(true);

  const rawFiscalYears = useLiveQuery(() => db.fiscalYears.toArray(), [], []);
  const liveSettings = useLiveQuery(() => db.settings.toCollection().first(), [], undefined);

  const fiscalYears = useMemo(() => {
    return [...(rawFiscalYears || [])].sort(
      (a, b) => new Date(a.startDate).getTime() - new Date(b.startDate).getTime()
    );
  }, [rawFiscalYears]);

  const refreshFiscalYears = useCallback(async () => {
    try {
      await ensureDefaultFiscalYears();
      setCachedId(getCachedActiveFiscalYearId());
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshFiscalYears();

    const handleFyChanged = (e: any) => {
      const nextId = e?.detail?.fiscalYearId ?? getCachedActiveFiscalYearId();
      setCachedId(nextId);
    };
    const handleDbSynced = () => {
      ensureDefaultFiscalYears().then(() => {
        setCachedId(getCachedActiveFiscalYearId());
      }).catch(() => {});
    };

    window.addEventListener('arka_fiscal_year_changed', handleFyChanged);
    window.addEventListener('arka_db_synced', handleDbSynced);
    return () => {
      window.removeEventListener('arka_fiscal_year_changed', handleFyChanged);
      window.removeEventListener('arka_db_synced', handleDbSynced);
    };
  }, [refreshFiscalYears]);

  const activeFiscalYear = useMemo<FiscalYear | null>(() => {
    if (fiscalYears.length === 0) return null;
    if (cachedId) {
      const found = fiscalYears.find(f => Number(f.id) === Number(cachedId));
      if (found) return found;
    }
    if (liveSettings?.activeFiscalYearId) {
      const found = fiscalYears.find(f => Number(f.id) === Number(liveSettings.activeFiscalYearId));
      if (found) return found;
    }
    return (
      fiscalYears.find(f => f.isDefault && f.status === 'open') ||
      fiscalYears.find(f => f.status === 'open' && isDateInFiscalYear(new Date(), f)) ||
      fiscalYears.find(f => f.status === 'open') ||
      fiscalYears[fiscalYears.length - 1] ||
      null
    );
  }, [fiscalYears, cachedId, liveSettings?.activeFiscalYearId]);

  useEffect(() => {
    if (activeFiscalYear?.id && getCachedActiveFiscalYearId() !== activeFiscalYear.id) {
      setCachedActiveFiscalYearId(activeFiscalYear.id);
      setCachedId(activeFiscalYear.id);
    }
  }, [activeFiscalYear?.id]);

  const setActiveFiscalYearById = useCallback(async (fiscalYearId: number) => {
    await setActiveFiscalYear(fiscalYearId);
    setCachedId(fiscalYearId);
  }, []);

  const value = useMemo<FiscalYearContextType>(() => ({
    fiscalYears,
    activeFiscalYear,
    activeFiscalYearId: activeFiscalYear?.id,
    isClosedYear: activeFiscalYear?.status === 'closed',
    isLoading,
    setActiveFiscalYearById,
    refreshFiscalYears
  }), [fiscalYears, activeFiscalYear, isLoading, setActiveFiscalYearById, refreshFiscalYears]);

  return (
    <FiscalYearContext.Provider value={value}>
      {children}
    </FiscalYearContext.Provider>
  );
};

export function useFiscalYear(): FiscalYearContextType {
  const ctx = useContext(FiscalYearContext);
  if (!ctx) {
    throw new Error('useFiscalYear must be used within FiscalYearProvider');
  }
  return ctx;
}
