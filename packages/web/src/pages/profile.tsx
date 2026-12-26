import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Separator } from "@/components/ui/separator";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/lib/auth";
import { apiRequest } from "@/lib/queryClient";
import { ApiTokensCard } from "@/components/api-tokens/ApiTokensCard";
import { AthleteSessionCard } from "@/components/sessions/AthleteSessionCard";
import { updateProfileSchema, changePasswordSchema, type UpdateProfile, type ChangePassword } from "@shared/schema";
import { User, Lock, Save, Eye, EyeOff, Mail, CheckCircle2, AlertCircle, Shield } from "lucide-react";

export default function Profile() {
  const { user } = useAuth();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [isChangingPassword, setIsChangingPassword] = useState(false);
  const [showCurrentPassword, setShowCurrentPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);

  const profileForm = useForm<UpdateProfile>({
    resolver: zodResolver(updateProfileSchema),
    defaultValues: {
      firstName: user?.firstName || "",
      lastName: user?.lastName || "",
      parentEmail: null,
    },
  });

  const { data: details } = useQuery<{ isMinor?: boolean | null; parentEmail?: string | null }>({
    queryKey: [`/api/users/${user?.id}/profile`],
    enabled: !!user?.id,
  });

  const passwordForm = useForm<ChangePassword>({
    resolver: zodResolver(changePasswordSchema),
    defaultValues: {
      currentPassword: "",
      newPassword: "",
      confirmPassword: "",
    },
  });

  const updateProfileMutation = useMutation({
    mutationFn: async (data: UpdateProfile) => {
      const response = await apiRequest("PUT", "/api/profile", data);
      return response.json();
    },
    onSuccess: (updatedUser) => {
      queryClient.invalidateQueries({ queryKey: ["/api/auth/me"] });
      queryClient.invalidateQueries({ queryKey: [`/api/users/${user?.id}/profile`] });
      toast({
        title: "Success",
        description: "Profile updated successfully",
      });
      // Update form with new values
      profileForm.reset({
        firstName: updatedUser.firstName,
        lastName: updatedUser.lastName,
        parentEmail: null,
      });
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to update profile",
        variant: "destructive",
      });
    },
  });

  const changePasswordMutation = useMutation({
    mutationFn: async (data: ChangePassword) => {
      const response = await apiRequest("PUT", "/api/profile/password", data);
      return response.json();
    },
    onSuccess: () => {
      toast({
        title: "Success",
        description: "Password changed successfully",
      });
      passwordForm.reset();
      setIsChangingPassword(false);
    },
    onError: (error: any) => {
      toast({
        title: "Error",
        description: error.message || "Failed to change password",
        variant: "destructive",
      });
    },
  });

  const sendVerificationEmailMutation = useMutation({
    mutationFn: async () => {
      const response = await apiRequest("POST", "/api/enhanced-auth/request-email-verification", {});
      const result = await response.json();
      if (!result.success) throw new Error(result.message);
      return result;
    },
    onSuccess: () => {
      toast({
        title: "Success",
        description: "Verification email sent! Please check your inbox.",
      });
    },
    onError: (error: any) => {
      toast({
        title: "Error",
        description: error.message || "Failed to send verification email",
        variant: "destructive",
      });
    },
  });

  const onProfileSubmit = (data: UpdateProfile) => {
    // Sent only when filled in: null would clear the address on file
    updateProfileMutation.mutate({ ...data, parentEmail: data.parentEmail || undefined });
  };

  const onPasswordSubmit = (data: ChangePassword) => {
    changePasswordMutation.mutate(data);
  };

  if (!user) {
    return <div>Loading...</div>;
  }

  // Check if this is the legacy admin account
  if (!user.id) {
    return (
      <div className="p-6 max-w-4xl mx-auto">
        <div className="mb-6">
          <h1 className="text-2xl font-semibold text-gray-900 flex items-center gap-2">
            <User className="h-6 w-6" />
            Profile Settings
          </h1>
        </div>
        <Card>
          <CardContent className="p-6">
            <div className="text-center space-y-4">
              <h3 className="text-lg font-semibold text-gray-900">Legacy Admin Account</h3>
              <p className="text-gray-600">
                Profile management is not available for the legacy admin account. 
                Please create a new admin user through the user management system to access profile features.
              </p>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="p-6 max-w-4xl mx-auto">
      <div className="mb-6">
        <h1 className="text-2xl font-semibold text-gray-900 flex items-center gap-2">
          <User className="h-6 w-6" />
          Profile Settings
        </h1>
        <p className="text-gray-600 mt-1">Manage your personal information and security settings</p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Personal Information */}
        <Card>
          <CardHeader>
            <CardTitle className="text-lg flex items-center gap-2">
              <User className="h-5 w-5" />
              Personal Information
            </CardTitle>
          </CardHeader>
          <CardContent>
            <Form {...profileForm}>
              <form onSubmit={profileForm.handleSubmit(onProfileSubmit)} className="space-y-4">
                <FormField
                  control={profileForm.control}
                  name="firstName"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>First Name</FormLabel>
                      <FormControl>
                        <Input 
                          {...field}
                          disabled={updateProfileMutation.isPending}
                          data-testid="input-profile-firstName"
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={profileForm.control}
                  name="lastName"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Last Name</FormLabel>
                      <FormControl>
                        <Input
                          {...field}
                          disabled={updateProfileMutation.isPending}
                          data-testid="input-profile-lastName"
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                {/* Only show for minor athletes */}
                {details?.isMinor && details.parentEmail && (
                  <div>
                    <Label htmlFor="profile-parentEmail">Parent/Guardian Email</Label>
                    <Input
                      id="profile-parentEmail"
                      value={details.parentEmail}
                      disabled
                      className="bg-gray-50"
                      data-testid="input-profile-parentEmail"
                    />
                    <p className="text-xs text-gray-500 mt-1">
                      Ask your organization admin to change this address
                    </p>
                  </div>
                )}
                {details?.isMinor && !details.parentEmail && (
                  <FormField
                    control={profileForm.control}
                    name="parentEmail"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Parent/Guardian Email</FormLabel>
                        <FormDescription>
                          Add your parent or guardian's email so they can monitor your athletic progress.
                        </FormDescription>
                        <FormControl>
                          <Input
                            type="email"
                            placeholder="parent@example.com"
                            {...field}
                            value={field.value ?? ''}
                            onChange={(e) => field.onChange(e.target.value || null)}
                            disabled={updateProfileMutation.isPending}
                            data-testid="input-profile-parentEmail"
                          />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                )}

                <div>
                  <FormLabel>Username</FormLabel>
                  <Input
                    value={user?.username || ""}
                    disabled
                    className="bg-gray-50"
                    data-testid="input-profile-username"
                  />
                  <p className="text-xs text-gray-500 mt-1">
                    Username cannot be changed
                  </p>
                </div>

                <div>
                  <FormLabel>Email</FormLabel>
                  <Input
                    value={user?.email || ""}
                    disabled
                    className="bg-gray-50"
                    data-testid="input-profile-email"
                  />
                  <p className="text-xs text-gray-500 mt-1">
                    Primary email cannot be changed
                  </p>
                </div>

                <Button
                  type="submit"
                  disabled={updateProfileMutation.isPending}
                  className="w-full"
                  data-testid="button-update-profile"
                >
                  <Save className="h-4 w-4 mr-2" />
                  {updateProfileMutation.isPending ? "Updating..." : "Update Profile"}
                </Button>
              </form>
            </Form>
          </CardContent>
        </Card>

        {/* Security Settings */}
        <Card>
          <CardHeader>
            <CardTitle className="text-lg flex items-center gap-2">
              <Lock className="h-5 w-5" />
              Security Settings
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="space-y-4">
              <div className="text-sm text-gray-600 space-y-2">
                <p><strong>Role:</strong> {user.role ? user.role.replace('_', ' ').replace(/\b\w/g, l => l.toUpperCase()) : 'Not assigned'}</p>
                <p><strong>Account Status:</strong> Active</p>
                <div className="flex items-center gap-2">
                  <strong>Email Status:</strong>
                  {user.emailVerified ? (
                    <span className="flex items-center gap-1 text-green-600">
                      <CheckCircle2 className="h-4 w-4" />
                      Verified
                    </span>
                  ) : (
                    <span className="flex items-center gap-1 text-amber-600">
                      <AlertCircle className="h-4 w-4" />
                      Not Verified
                    </span>
                  )}
                </div>
              </div>

              <Separator />
              {user.emailVerified && (
                <p className="text-sm text-gray-600">Did your email address change? Verify the new one to get session emails.</p>
              )}
              <Button
                onClick={() => sendVerificationEmailMutation.mutate()}
                disabled={sendVerificationEmailMutation.isPending}
                variant="outline"
                className="w-full"
              >
                <Mail className="h-4 w-4 mr-2" />
                {sendVerificationEmailMutation.isPending ? "Sending..." : "Send Verification Email"}
              </Button>

              <Separator />

              {!isChangingPassword ? (
                <Button
                  onClick={() => setIsChangingPassword(true)}
                  variant="outline"
                  className="w-full"
                  data-testid="button-change-password"
                >
                  <Lock className="h-4 w-4 mr-2" />
                  Change Password
                </Button>
              ) : (
                <Form {...passwordForm}>
                  <form onSubmit={passwordForm.handleSubmit(onPasswordSubmit)} className="space-y-4">
                    <FormField
                      control={passwordForm.control}
                      name="currentPassword"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>Current Password</FormLabel>
                          <FormControl>
                            <div className="relative">
                              <Input 
                                {...field}
                                type={showCurrentPassword ? "text" : "password"}
                                disabled={changePasswordMutation.isPending}
                                data-testid="input-current-password"
                                className="pr-10"
                              />
                              <button
                                type="button"
                                className="absolute right-3 top-3 text-gray-400 hover:text-gray-600 focus:text-gray-600 focus:outline-hidden"
                                onClick={() => setShowCurrentPassword(!showCurrentPassword)}
                                disabled={changePasswordMutation.isPending}
                                tabIndex={-1}
                                aria-label={showCurrentPassword ? "Hide password" : "Show password"}
                              >
                                {showCurrentPassword ? (
                                  <EyeOff className="h-4 w-4" />
                                ) : (
                                  <Eye className="h-4 w-4" />
                                )}
                              </button>
                            </div>
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />

                    <FormField
                      control={passwordForm.control}
                      name="newPassword"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>New Password</FormLabel>
                          <FormControl>
                            <div className="relative">
                              <Input 
                                {...field}
                                type={showNewPassword ? "text" : "password"}
                                disabled={changePasswordMutation.isPending}
                                data-testid="input-new-password"
                                className="pr-10"
                              />
                              <button
                                type="button"
                                className="absolute right-3 top-3 text-gray-400 hover:text-gray-600 focus:text-gray-600 focus:outline-hidden"
                                onClick={() => setShowNewPassword(!showNewPassword)}
                                disabled={changePasswordMutation.isPending}
                                tabIndex={-1}
                                aria-label={showNewPassword ? "Hide password" : "Show password"}
                              >
                                {showNewPassword ? (
                                  <EyeOff className="h-4 w-4" />
                                ) : (
                                  <Eye className="h-4 w-4" />
                                )}
                              </button>
                            </div>
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />

                    <FormField
                      control={passwordForm.control}
                      name="confirmPassword"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>Confirm New Password</FormLabel>
                          <FormControl>
                            <div className="relative">
                              <Input 
                                {...field}
                                type={showConfirmPassword ? "text" : "password"}
                                disabled={changePasswordMutation.isPending}
                                data-testid="input-confirm-password"
                                className="pr-10"
                              />
                              <button
                                type="button"
                                className="absolute right-3 top-3 text-gray-400 hover:text-gray-600 focus:text-gray-600 focus:outline-hidden"
                                onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                                disabled={changePasswordMutation.isPending}
                                tabIndex={-1}
                                aria-label={showConfirmPassword ? "Hide password" : "Show password"}
                              >
                                {showConfirmPassword ? (
                                  <EyeOff className="h-4 w-4" />
                                ) : (
                                  <Eye className="h-4 w-4" />
                                )}
                              </button>
                            </div>
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />

                    <div className="flex gap-2">
                      <Button
                        type="submit"
                        disabled={changePasswordMutation.isPending}
                        data-testid="button-save-password"
                      >
                        <Save className="h-4 w-4 mr-2" />
                        {changePasswordMutation.isPending ? "Saving..." : "Save Password"}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => {
                          setIsChangingPassword(false);
                          passwordForm.reset();
                        }}
                        disabled={changePasswordMutation.isPending}
                        data-testid="button-cancel-password"
                      >
                        Cancel
                      </Button>
                    </div>
                  </form>
                </Form>
              )}
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Coaches and admins who train (AM-FEAT-038); athletes have it on My Profile */}
      {user.role !== "athlete" && <AthleteSessionCard athleteId={user.id} className="mt-6" />}

      {/* AI agent API tokens (coaches and org admins only) */}
      <div className="mt-6">
        <ApiTokensCard />
      </div>
    </div>
  );
}