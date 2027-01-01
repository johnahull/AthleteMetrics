/**
 * AthleteOrgContext - Manages organization filtering for athlete views
 * Provides organization filter state with localStorage persistence
 */

import React, { createContext, useContext, useState, useEffect, useMemo, useRef } from 'react';
import { useAuth } from './auth';
import { getAthleteOrgFilter, setAthleteOrgFilter } from './athlete-org-storage';

/**
 * Filter mode types:
 * - 'all': Show all organizations
 * - 'personal': Show only personal data (no organization)
 * - string (org ID): Show specific organization
 */
export type FilterMode = 'all' | 'personal' | string;

/**
 * Organization option for display in selectors
 */
export interface OrganizationOption {
  id: string;
  name: string;
}

/**
 * Context value shape
 */
export interface AthleteOrgContextType {
  filterMode: FilterMode;
  setFilterMode: (mode: FilterMode) => void;
  organizations: OrganizationOption[];
}

export const AthleteOrgContext = createContext<AthleteOrgContextType | undefined>(undefined);

export function AthleteOrgProvider({ children }: { children: React.ReactNode }) {
  const { user, userOrganizations } = useAuth();
  const [filterMode, setFilterModeState] = useState<FilterMode>('all');

  // Track previous organizations to prevent unnecessary re-validation
  const prevOrgsRef = useRef<OrganizationOption[]>([]);

  // Track if we've initialized from localStorage for this user
  const isInitializedRef = useRef<string | null>(null);

  // Convert userOrganizations to OrganizationOption array
  // Use stable dependency: stringify org IDs instead of array reference
  const orgIds = userOrganizations?.map(org => org?.organizationId).filter(Boolean).sort().join(',') || '';
  const organizations = useMemo<OrganizationOption[]>(() => {
    if (!userOrganizations || userOrganizations.length === 0) {
      return [];
    }
    return userOrganizations
      .filter(org => org && org.organizationId) // Filter out invalid entries
      .map(org => ({
        id: org.organizationId,
        name: org.organizationName || 'Unknown Organization',
      }));
  }, [orgIds, userOrganizations]);

  // Combined effect: Initialize from localStorage and handle organization changes
  // This prevents race conditions between two separate effects
  useEffect(() => {
    if (!user?.id) {
      // User logged out, reset state
      setFilterModeState('all');
      isInitializedRef.current = null;
      prevOrgsRef.current = [];
      return;
    }

    if (!userOrganizations) {
      // Memberships are still loading, or failed to load: a stored organization cannot be checked yet, so show 'all'
      // without saving it, and read the stored choice again once they are there. 'personal' needs no organization.
      isInitializedRef.current = null;
      setFilterModeState(getAthleteOrgFilter(user.id) === 'personal' ? 'personal' : 'all');
      return;
    }

    // Check if organizations actually changed (deep equality by comparing IDs)
    const prevOrgIds = prevOrgsRef.current.map(org => org.id).sort().join(',');
    const currentOrgIds = organizations.map(org => org.id).sort().join(',');
    const orgsChanged = prevOrgIds !== currentOrgIds;

    // Determine if this is the first initialization for this user
    const isFirstInit = isInitializedRef.current !== user.id;

    if (isFirstInit) {
      // First initialization for this user - load from localStorage
      isInitializedRef.current = user.id;
      prevOrgsRef.current = organizations;

      const storedFilter = getAthleteOrgFilter(user.id);

      // Validate stored filter
      if (storedFilter === 'all' || storedFilter === 'personal') {
        setFilterModeState(storedFilter);
      } else if (storedFilter) {
        // Check if stored org ID exists in user's organizations
        const orgExists = organizations.some(org => org.id === storedFilter);
        if (orgExists) {
          setFilterModeState(storedFilter);
        } else {
          // Invalid org ID, reset to 'all' and persist
          setFilterModeState('all');
          setAthleteOrgFilter(user.id, 'all');
        }
      } else {
        // No stored filter - default to 'all' and persist it
        setFilterModeState('all');
        setAthleteOrgFilter(user.id, 'all');
      }
    } else if (orgsChanged) {
      // Organizations changed after initialization - re-validate current filter
      prevOrgsRef.current = organizations;

      // If current filter is an org ID, check if it still exists
      if (filterMode !== 'all' && filterMode !== 'personal') {
        const orgExists = organizations.some(org => org.id === filterMode);
        if (!orgExists) {
          // Org no longer exists, reset to 'all'
          setFilterModeState('all');
          setAthleteOrgFilter(user.id, 'all');
        }
      }
    }
  }, [user?.id, userOrganizations, organizations, filterMode]);

  /**
   * Set filter mode with validation and persistence
   */
  const setFilterMode = (mode: FilterMode) => {
    if (!user?.id) {
      console.warn('Cannot set filter mode without authenticated user');
      return;
    }

    // Validate org ID if not 'all' or 'personal'
    if (mode !== 'all' && mode !== 'personal') {
      const orgExists = organizations.some(org => org.id === mode);
      if (!orgExists) {
        console.warn(`Organization ${mode} not found in user's organizations, defaulting to 'all'`);
        setFilterModeState('all');
        setAthleteOrgFilter(user.id, 'all');
        return;
      }
    }

    // Update state and persist
    setFilterModeState(mode);
    setAthleteOrgFilter(user.id, mode);
  };

  return (
    <AthleteOrgContext.Provider
      value={{
        filterMode,
        setFilterMode,
        organizations,
      }}
    >
      {children}
    </AthleteOrgContext.Provider>
  );
}

/**
 * Hook to access athlete organization filter context
 *
 * Provides current filter mode, organization list, and methods to change filter mode.
 * The filter mode controls which measurements are displayed:
 * - 'all': All organizations plus personal measurements
 * - 'personal': Only self-entered measurements (no organization)
 * - string (org ID): Measurements from a specific organization
 *
 * Filter selection is automatically persisted to localStorage and restored
 * across sessions and navigation.
 *
 * @example
 * ```tsx
 * const { filterMode, setFilterMode, organizations } = useAthleteOrg();
 *
 * // Switch to self-entered only view
 * setFilterMode('personal');
 *
 * // Switch to specific organization
 * setFilterMode(organizations[0].id);
 *
 * // Switch to all organizations
 * setFilterMode('all');
 * ```
 *
 * @returns {AthleteOrgContextType} Context value with filterMode, setFilterMode, and organizations
 * @throws {Error} If used outside AthleteOrgProvider
 */
export function useAthleteOrg() {
  const context = useContext(AthleteOrgContext);
  if (context === undefined) {
    throw new Error('useAthleteOrg must be used within an AthleteOrgProvider');
  }
  return context;
}

/**
 * The one organization an athlete's page is about: the organization chosen in the switcher, otherwise the only one they
 * belong to. An athlete of several organizations who has not chosen one gets none, and `needsChoice` is true.
 */
export function useAthleteViewOrganization() {
  const { organizationContext } = useAuth();
  const context = useContext(AthleteOrgContext);
  const organizations = context?.organizations ?? [];
  const selected = organizations.find(org => org.id === context?.filterMode);
  const needsChoice = !selected && organizations.length > 1;
  const organizationId = selected?.id ?? (needsChoice ? null : organizationContext);
  return {
    organizationId,
    organizationName: organizations.find(org => org.id === organizationId)?.name,
    needsChoice,
  };
}
