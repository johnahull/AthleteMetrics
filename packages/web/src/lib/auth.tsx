import React, { createContext, useContext, useState, useEffect } from 'react';
import { useLocation } from 'wouter';
import { EnhancedUser, ImpersonationStatus, UserOrganization } from './types/user';
import { apiClient } from './api';
import { clearFormStorageForUser } from './form-storage';
import { clearPendingJoinCode } from './pending-join-code';
import { queryClient, setSessionExpiredHandler } from './queryClient';

interface AuthContextType {
  user: EnhancedUser | null;
  isLoading: boolean;
  organizationContext: string | null;
  userOrganizations: UserOrganization[] | null;
  /** True while the signed-in user's organization memberships are being fetched */
  organizationsLoading: boolean;
  /** True when fetching the memberships failed (userOrganizations stays null) */
  organizationsError: boolean;
  refetchOrganizations: () => Promise<void>;
  setOrganizationContext: (orgId: string | null) => void;
  login: (username: string, password: string) => Promise<{ success: boolean; redirectUrl?: string; message?: string }>;
  logout: () => void;
  impersonationStatus: ImpersonationStatus | null;
  startImpersonation: (userId: string) => Promise<{ success: boolean; message?: string }>;
  stopImpersonation: () => Promise<{ success: boolean; message?: string }>;
  checkImpersonationStatus: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<EnhancedUser | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [organizationContext, setOrganizationContext] = useState<string | null>(null);
  const [userOrganizations, setUserOrganizations] = useState<UserOrganization[] | null>(null);
  const [organizationsLoading, setOrganizationsLoading] = useState(false);
  const [organizationsError, setOrganizationsError] = useState(false);
  const [impersonationStatus, setImpersonationStatus] = useState<ImpersonationStatus | null>(null);
  const [, setLocation] = useLocation();

  useEffect(() => {
    checkAuth();
  }, []);

  // While signed in, a 401 from a query may mean the server ended the session. Some endpoints answer 401 for
  // other reasons, so ask /api/auth/me first; only a 401 there drops local state and goes to /login.
  useEffect(() => {
    if (!user) return;
    let checking = false;
    let active = true; // false once this user's handler is gone (logout, user change, unmount)
    setSessionExpiredHandler(async () => {
      if (checking) return;
      checking = true;
      try {
        const res = await fetch('/api/auth/me', { credentials: 'include' });
        if (res.status !== 401) return;
      } catch {
        return; // network error: not proof the session ended
      } finally {
        checking = false;
      }
      if (!active) return;
      // Same clean-up as logout (shared devices)
      clearFormStorageForUser(user.id);
      clearPendingJoinCode();
      setUser(null);
      setUserOrganizations(null);
      setOrganizationContext(null);
      setImpersonationStatus(null);
      apiClient.clearCsrfTokenCache();
      queryClient.clear();
      setLocation('/login');
    });
    return () => {
      active = false;
      setSessionExpiredHandler(null);
    };
  }, [user]);

  useEffect(() => {
    // Also for non-admins: while impersonating, the signed-in user is the target and needs the banner
    let active = true; // false once the user changes: a late answer must not apply to the next one
    const cleanup = () => {
      active = false;
    };
    if (user) {
      checkImpersonationStatus(() => active);
    }
    if (!user || user.isSiteAdmin) return cleanup;
    fetchUserOrganizations().then((organizations) => {
      if (active && organizations?.length === 1) {
        setOrganizationContext((current) => current ?? organizations[0].organizationId);
      }
    });
    return cleanup;
  }, [user]);

  const fetchUserOrganizations = async (): Promise<UserOrganization[] | undefined> => {
    setOrganizationsLoading(true);
    setOrganizationsError(false);
    try {
      const response = await fetch('/api/auth/me/organizations', {
        credentials: 'include'
      });
      if (response.ok) {
        const data = await response.json();
        setUserOrganizations(data);
        return data;
      } else {
        setUserOrganizations(null);
        setOrganizationsError(true);
      }
    } catch (error) {
      console.error('Failed to fetch user organizations:', error);
      setUserOrganizations(null);
      setOrganizationsError(true);
    } finally {
      setOrganizationsLoading(false);
    }
  };

  const checkAuth = async () => {
    try {
      const response = await fetch('/api/auth/me', {
        credentials: 'include'
      });
      if (response.ok) {
        const data = await response.json();
        setUser(data.user);
        
        // Auto-set organization context for users with exactly one organization
        // This applies to both site admins and regular users to improve UX
        if (data.user) {
          try {
            const orgResponse = await fetch('/api/auth/me/organizations', {
              credentials: 'include'
            });
            if (orgResponse.ok) {
              const organizations = await orgResponse.json();
              console.log('[AuthProvider] Fetched user organizations:', organizations);
              setUserOrganizations(organizations);
              // Only auto-select if user has exactly one organization to avoid confusion
              if (organizations && organizations.length === 1) {
                console.log('[AuthProvider] Auto-setting organizationContext to:', organizations[0].organizationId);
                setOrganizationContext(organizations[0].organizationId);
              }
            }
          } catch (orgError) {
            console.error('Failed to fetch user organizations:', orgError);
          }
        }
      } else {
        setUser(null);
        setOrganizationContext(null);
      }
    } catch (error) {
      console.error('Auth check failed:', error);
      setUser(null);
      setOrganizationContext(null);
    } finally {
      setIsLoading(false);
    }
  };

  // Retried: without an answer an impersonating admin has no stop button
  const checkImpersonationStatus = async (isCurrent: () => boolean = () => true) => {
    for (const delay of [0, 1000, 3000]) {
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      if (!isCurrent()) return;
      try {
        const response = await fetch('/api/admin/impersonation-status', {
          credentials: 'include'
        });
        if (response.ok) {
          const data = await response.json();
          if (isCurrent()) setImpersonationStatus(data);
          return;
        }
        // Only a server error or the rate limit can go away by itself
        if (response.status < 500 && response.status !== 429) return;
      } catch (error) {
        console.error('Failed to check impersonation status:', error);
      }
    }
  };

  const startImpersonation = async (userId: string): Promise<{ success: boolean; message?: string }> => {
    try {
      const data = await apiClient.post<{ user: EnhancedUser; impersonationStatus: ImpersonationStatus; message: string }>(`/admin/impersonate/${userId}`, {});
      // The previous user's organization and memberships must not apply to the next one
      setOrganizationContext(null);
      setUserOrganizations(null);
      setUser(data.user);
      setImpersonationStatus(data.impersonationStatus);
      // Cached responses belong to the previous user
      queryClient.resetQueries();
      return { success: true, message: data.message };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Network error occurred';
      return { success: false, message };
    }
  };

  const stopImpersonation = async (): Promise<{ success: boolean; message?: string }> => {
    try {
      const data = await apiClient.post<{ user: EnhancedUser; impersonationStatus: ImpersonationStatus; message: string }>('/admin/stop-impersonation', {});
      // The previous user's organization and memberships must not apply to the next one
      setOrganizationContext(null);
      setUserOrganizations(null);
      setUser(data.user);
      setImpersonationStatus(data.impersonationStatus);
      // Cached responses belong to the previous user
      queryClient.resetQueries();
      return { success: true, message: data.message };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Network error occurred';
      return { success: false, message };
    }
  };

  const login = async (username: string, password: string): Promise<{ success: boolean; redirectUrl?: string; message?: string }> => {
    setIsLoading(true);
    try {
      const response = await fetch('/api/auth/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        credentials: 'include',
        body: JSON.stringify({ username, password }),
      });

      if (!response.ok) {
        const error = await response.json();
        return { success: false, message: error.message || 'Login failed' };
      }

      const data = await response.json();
      setUser(data.user);

      // Redirect to the specified URL or default to dashboard
      setLocation(data.redirectUrl || '/dashboard');
      return { success: true, redirectUrl: data.redirectUrl || '/dashboard' };
    } catch (error) {
      return { success: false, message: 'Network error occurred' };
    } finally {
      setIsLoading(false);
    }
  };

  const logout = async () => {
    clearPendingJoinCode();
    try {
      // Clear form storage before logout (for security on shared devices)
      if (user?.id) {
        clearFormStorageForUser(user.id);
      }

      await fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'include'
      });
      setUser(null);
      setUserOrganizations(null);
      setOrganizationContext(null);
      setImpersonationStatus(null);
      // Clear CSRF token cache to prevent session desync on re-login
      apiClient.clearCsrfTokenCache();
      // Cached API responses belong to this user (e.g. admin-only organization fields): never reuse them for the next sign-in
      queryClient.clear();
      setLocation('/login');
    } catch (error) {
      console.error('Logout failed:', error);
      // Clear form storage even on error
      if (user?.id) {
        clearFormStorageForUser(user.id);
      }
      setUser(null);
      setUserOrganizations(null);
      setOrganizationContext(null);
      setImpersonationStatus(null);
      // Clear CSRF token cache even on error
      apiClient.clearCsrfTokenCache();
      queryClient.clear();
      setLocation('/login');
    }
  };

  return (
    <AuthContext.Provider value={{
      user,
      login,
      logout,
      isLoading,
      organizationContext,
      userOrganizations,
      organizationsLoading,
      organizationsError,
      refetchOrganizations: async () => { await fetchUserOrganizations(); },
      setOrganizationContext,
      impersonationStatus,
      startImpersonation,
      stopImpersonation,
      checkImpersonationStatus
    }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}