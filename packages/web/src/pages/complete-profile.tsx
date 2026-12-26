import { useEffect, useState } from 'react';
import { format } from 'date-fns';
import { useLocation } from 'wouter';
import { useQuery } from '@tanstack/react-query';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { AlertCircle, CheckCircle2, Loader2, Mail, XCircle } from 'lucide-react';
import { useAuth } from '@/lib/auth';
import { apiClient } from '@/lib/api';
import { safeRedirectPath } from '@/utils/safe-redirect';
import { clearPendingJoinCode, getPendingJoinCode } from '@/lib/pending-join-code';
import { isUnder13, isMinorAge } from '@shared/coppa-utils';

export default function CompleteProfile() {
  const { user, isLoading, logout } = useAuth();
  const [, setLocation] = useLocation();
  const missing = user?.missingProfileFields ?? [];
  const needDob = missing.includes('birthDate');
  const needEmail = missing.includes('email');

  const [birthDate, setBirthDate] = useState('');
  const [email, setEmail] = useState('');
  const [parentEmail, setParentEmail] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [consentSent, setConsentSent] = useState(false);
  const [consentMessage, setConsentMessage] = useState('');
  const [emailChecking, setEmailChecking] = useState(false);
  const [emailAvailable, setEmailAvailable] = useState<boolean | null>(null);
  const [emailError, setEmailError] = useState('');
  const [joinCode, setJoinCode] = useState(getPendingJoinCode);
  const [joinNotice, setJoinNotice] = useState('');

  const under13 = (() => {
    if (!birthDate) return false;
    try { return isUnder13(birthDate); } catch { return false; }
  })();
  const minor = (() => {
    if (!birthDate) return false;
    try { return isMinorAge(birthDate); } catch { return false; }
  })();

  // An under-13 athlete is signed out after this page, so the join request goes with the profile
  const joinOrgQuery = useQuery({
    queryKey: ['join-code-organization', joinCode],
    queryFn: async (): Promise<{ name: string; autoApproveRequests: boolean } | null> => {
      const res = await fetch(`/api/organizations/join/${joinCode}`);
      if (res.status === 400 || res.status === 404) return null; // unknown code, or not accepting requests
      if (!res.ok) throw new Error('Could not load the organization');
      return (await res.json()).organization;
    },
    enabled: under13 && !!joinCode,
    retry: false,
  });
  const joinOrg = joinOrgQuery.data;
  // Until the organization is known (null = no such organization) or the user picks "Don't join"
  const joinOrgUnresolved = under13 && !!joinCode && joinOrg === undefined;

  useEffect(() => {
    if (!isLoading && !user && !consentSent) setLocation('/login');
    // Nothing left to complete (e.g. fixed in another session): leave the page
    if (!isLoading && user && missing.length === 0 && !submitting) setLocation('/dashboard');
  }, [isLoading, user, missing.length, submitting, consentSent, setLocation]);

  // Debounced availability check, same endpoint as registration
  useEffect(() => {
    if (!needEmail || !email.includes('@')) {
      setEmailAvailable(null);
      setEmailError('');
      return;
    }
    const timer = setTimeout(async () => {
      setEmailChecking(true);
      try {
        const response = await fetch(`/api/auth/check-email?email=${encodeURIComponent(email)}`);
        const data = await response.json();
        setEmailAvailable(data.available);
        setEmailError(data.available ? '' : data.message);
      } catch {
        setEmailError('Unable to check email');
      } finally {
        setEmailChecking(false);
      }
    }, 500);
    return () => clearTimeout(timer);
  }, [email, needEmail]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (under13 && !parentEmail.trim()) {
      setError('A parent or guardian email is required for athletes under 13.');
      return;
    }
    const body: Record<string, string> = {};
    if (needDob) body.birthDate = birthDate;
    if (needEmail) body.email = email.trim().toLowerCase();
    if (needDob && minor && parentEmail.trim()) body.parentEmail = parentEmail.trim().toLowerCase();

    // Only with the organization's name on screen: the code may come from someone else on a shared device
    if (under13 && joinCode && joinOrg) body.joinCode = joinCode;

    setSubmitting(true);
    try {
      const data = await apiClient.post<{
        requiresParentalConsent?: boolean;
        message?: string;
        join?: { organizationName?: string; error?: string };
      }>('/profile/complete', body);
      if (data.requiresParentalConsent) {
        clearPendingJoinCode();
        if (data.join?.organizationName) {
          setJoinNotice(`Your request to join ${data.join.organizationName} is saved. ${joinOrg?.autoApproveRequests ? 'It goes through' : 'We will send it'} once a parent or guardian approves your account.`);
        } else if (data.join?.error) {
          setJoinNotice(/^You (are )?already/.test(data.join.error)
            ? `${data.join.error}.`
            : `${data.join.error}. You can open the join link again once your account is approved.`);
        }
        setConsentMessage(data.message ?? '');
        setConsentSent(true);
        return;
      }
      // Full load re-runs the auth check, so the layout sees the completed profile
      window.location.assign(safeRedirectPath(new URLSearchParams(window.location.search).get('redirect'))
        ?? (joinCode ? `/join/${joinCode}` : '/dashboard'));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save your profile');
    } finally {
      setSubmitting(false);
    }
  };

  if (consentSent) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50 px-4 py-8">
        <Card className="w-full max-w-md">
          <CardHeader className="text-center">
            <CardTitle className="text-2xl">Check with your parent</CardTitle>
            <CardDescription>
              {consentMessage || 'A consent email has been sent to your parent or guardian. You will be able to log in once they approve your account.'}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {joinNotice && (
              <Alert>
                <AlertDescription>{joinNotice}</AlertDescription>
              </Alert>
            )}
            <Button className="w-full" onClick={() => window.location.assign('/login')}>
              Back to Login
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (isLoading || !user) {
    return <div className="min-h-screen flex items-center justify-center bg-gray-50"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>;
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50 px-4 py-8">
      <Card className="w-full max-w-md">
        <CardHeader className="text-center">
          <img src="/logo-128.png" alt="AthleteMetrics logo" className="h-16 w-16 mx-auto mb-4" />
          <CardTitle className="text-2xl">Complete your profile</CardTitle>
          <CardDescription>
            We need a few more details before you continue. Your date of birth is used to apply the right privacy protections.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-4">
            {error && (
              <Alert variant="destructive">
                <AlertCircle className="h-4 w-4" />
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}

            {needDob && (
              <div className="grid gap-y-2">
                <Label htmlFor="birthDate">Date of Birth</Label>
                <Input
                  id="birthDate"
                  type="date"
                  value={birthDate}
                  onChange={(e) => setBirthDate(e.target.value)}
                  max={format(new Date(), 'yyyy-MM-dd')}
                  required
                />
              </div>
            )}

            {needDob && minor && (
              <div className="grid gap-y-2">
                <Label htmlFor="parentEmail">
                  Parent or Guardian Email {under13 && <span className="text-red-500">*</span>}
                </Label>
                {under13 && (
                  <Alert className="border-amber-200 bg-amber-50">
                    <AlertCircle className="h-4 w-4 text-amber-600" />
                    <AlertDescription className="text-amber-800 text-sm">
                      Federal law (COPPA) requires parental consent for users under 13. A consent email will be sent to your parent or guardian. You will be able to log in once they approve.
                    </AlertDescription>
                  </Alert>
                )}
                <Input
                  id="parentEmail"
                  type="email"
                  value={parentEmail}
                  onChange={(e) => setParentEmail(e.target.value)}
                  placeholder="parent@example.com"
                  required={under13}
                />
              </div>
            )}

            {needEmail && (
              <div className="grid gap-y-2">
                <Label htmlFor="email">Email</Label>
                <div className="relative">
                  <Mail className="absolute left-3 top-3 h-4 w-4 text-gray-400" />
                  <Input
                    id="email"
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com"
                    className="pl-10"
                    required
                  />
                  {emailChecking && <Loader2 className="absolute right-3 top-3 h-4 w-4 animate-spin text-gray-400" />}
                  {!emailChecking && emailAvailable === true && <CheckCircle2 className="absolute right-3 top-3 h-4 w-4 text-green-500" />}
                  {!emailChecking && emailAvailable === false && <XCircle className="absolute right-3 top-3 h-4 w-4 text-red-500" />}
                </div>
                {emailError && <p className="text-sm text-red-500">{emailError}</p>}
              </div>
            )}

            {under13 && joinCode && !joinOrgQuery.isLoading && (
              <Alert>
                <AlertDescription>
                  {joinOrg === null ? (
                    'We could not find the organization from your join link. You can open the link again once your account is approved.'
                  ) : (
                    <>
                      <p>
                        {!joinOrg ? (
                          'Could not load the organization from your join link.'
                        ) : joinOrg.autoApproveRequests ? (
                          <>You are joining <strong>{joinOrg.name}</strong>. The request goes through once your parent or guardian approves.</>
                        ) : (
                          <>We will send your request to <strong>{joinOrg.name}</strong> once your parent or guardian approves.</>
                        )}
                      </p>
                      <div className="mt-1 flex gap-4">
                        {!joinOrg && (
                          <Button
                            type="button"
                            variant="link"
                            className="h-auto p-0"
                            disabled={joinOrgQuery.isFetching}
                            onClick={() => joinOrgQuery.refetch()}
                          >
                            Try again
                          </Button>
                        )}
                        <Button
                          type="button"
                          variant="link"
                          className="h-auto p-0"
                          onClick={() => { clearPendingJoinCode(); setJoinCode(null); }}
                        >
                          Don't join
                        </Button>
                      </div>
                    </>
                  )}
                </AlertDescription>
              </Alert>
            )}

            <Button type="submit" className="w-full" disabled={submitting || emailAvailable === false || joinOrgUnresolved}>
              {submitting ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Saving...</> : 'Continue'}
            </Button>
            <Button type="button" variant="ghost" className="w-full" onClick={logout}>
              Log out
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
