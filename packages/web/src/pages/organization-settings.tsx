import type { z } from "zod";
/**
 * Organization Settings Page (Site Admin Only)
 * Allows site admins to manage organization settings including:
 * - Basic organization info (name, description, location)
 * - Feature flags (benchmarksEnabled, allowCustomBenchmarks)
 * - Organization status (isActive)
 */

import { useParams, useLocation } from "wouter";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Separator } from "@/components/ui/separator";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { AlertTriangle } from "lucide-react";
import { ArrowLeft, Save, Settings } from "lucide-react";
import { Link } from "wouter";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useQuery } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/lib/auth";
import { useOrganization, useUpdateOrganization } from "@/lib/organization-api";
import { updateOrganizationSchema } from "@shared/schema";
import type { UpdateOrganization, SiteSettings } from "@shared/schema";
import { OrganizationTypeSelector } from "@/components/organization-type-selector";

// Loading spinner component
const LoadingSpinner = ({ text }: { text: string }) => (
  <div className="flex items-center justify-center py-12">
    <div className="text-center">
      <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary mx-auto"></div>
      <p className="mt-2 text-muted-foreground">{text}</p>
    </div>
  </div>
);

export default function OrganizationSettings() {
  const params = useParams();
  const organizationId = params.id;
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const { user } = useAuth();

  // Fetch organization data
  const { data: organization, isLoading, error } = useOrganization(organizationId);

  // Fetch site settings to determine which toggles should be disabled
  const { data: siteSettings } = useQuery<Pick<SiteSettings, 'sprintFvEnabled' | 'wellnessModuleEnabled'>>({
    queryKey: ['/api/site-settings/public'],
    staleTime: 5 * 60 * 1000,
  });

  // Update mutation
  const updateMutation = useUpdateOrganization(organizationId!);

  // Form setup with React Hook Form + Zod validation
  const form = useForm<z.input<typeof updateOrganizationSchema>, unknown, UpdateOrganization>({
    resolver: zodResolver(updateOrganizationSchema),
    values: organization ? {
      name: organization.name,
      description: organization.description || '',
      location: organization.location || '',
      orgType: organization.orgType || 'club',
      isActive: organization.isActive,
      benchmarksEnabled: organization.benchmarksEnabled || false,
      allowCustomBenchmarks: organization.allowCustomBenchmarks || false,
      aiEnabledBySiteAdmin: organization.aiEnabledBySiteAdmin || false,
      wellnessEnabled: organization.wellnessEnabled ?? true,
      sprintFvEnabled: organization.sprintFvEnabled ?? false,
      customMetricsEnabled: organization.customMetricsEnabled || false,
      coppaEnabled: organization.coppaEnabled || false,
      coppaContactEmail: organization.coppaContactEmail || undefined,
    } : undefined,
  });

  // Watch coppaEnabled so we can conditionally enforce coppaContactEmail
  const coppaEnabled = useWatch({ control: form.control, name: 'coppaEnabled' });
  const wasOriginallyEnabled = organization?.coppaEnabled ?? false;
  const isDisablingCoppa = wasOriginallyEnabled && coppaEnabled === false;

  // Handle form submission
  const onSubmit = async (data: UpdateOrganization) => {
    try {
      // Only send fields that have changed
      const changedFields: UpdateOrganization = {};

      if (data.name !== organization?.name) {
        changedFields.name = data.name;
      }
      if (data.description !== organization?.description) {
        changedFields.description = data.description;
      }
      if (data.location !== organization?.location) {
        changedFields.location = data.location;
      }
      if (data.orgType !== organization?.orgType) {
        changedFields.orgType = data.orgType;
      }
      if (data.isActive !== organization?.isActive) {
        changedFields.isActive = data.isActive;
      }
      if (data.benchmarksEnabled !== organization?.benchmarksEnabled) {
        changedFields.benchmarksEnabled = data.benchmarksEnabled;
      }
      if (data.allowCustomBenchmarks !== organization?.allowCustomBenchmarks) {
        changedFields.allowCustomBenchmarks = data.allowCustomBenchmarks;
      }
      if (data.aiEnabledBySiteAdmin !== organization?.aiEnabledBySiteAdmin) {
        changedFields.aiEnabledBySiteAdmin = data.aiEnabledBySiteAdmin;
      }
      if (data.wellnessEnabled !== organization?.wellnessEnabled) {
        changedFields.wellnessEnabled = data.wellnessEnabled;
      }
      if (data.sprintFvEnabled !== organization?.sprintFvEnabled) {
        changedFields.sprintFvEnabled = data.sprintFvEnabled;
      }
      if (data.customMetricsEnabled !== organization?.customMetricsEnabled) {
        changedFields.customMetricsEnabled = data.customMetricsEnabled;
      }
      if (data.coppaEnabled !== organization?.coppaEnabled) {
        changedFields.coppaEnabled = data.coppaEnabled;
      }
      if ((data.coppaContactEmail || null) !== (organization?.coppaContactEmail || null)) {
        changedFields.coppaContactEmail = data.coppaContactEmail || null;
      }

      // If no changes, don't make API call
      if (Object.keys(changedFields).length === 0) {
        toast({
          title: "No changes",
          description: "No settings were modified.",
        });
        return;
      }

      await updateMutation.mutateAsync(changedFields);

      toast({
        title: "Settings updated",
        description: "Organization settings have been updated successfully.",
      });
    } catch (error) {
      toast({
        title: "Update failed",
        description: error instanceof Error ? error.message : "Failed to update organization settings",
        variant: "destructive",
      });
    }
  };

  // Site admin access check
  if (!user?.isSiteAdmin) {
    return (
      <div className="container mx-auto p-6">
        <Card>
          <CardHeader>
            <CardTitle className="text-destructive">Access Denied</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-muted-foreground">
              Only site administrators can access organization settings.
            </p>
            <Button
              variant="outline"
              className="mt-4"
              onClick={() => navigate(`/organizations/${organizationId}`)}
            >
              <ArrowLeft className="mr-2 h-4 w-4" />
              Back to Organization
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  // Loading state
  if (isLoading) {
    return (
      <div className="container mx-auto p-6">
        <LoadingSpinner text="Loading organization settings..." />
      </div>
    );
  }

  // Error state
  if (error || !organization) {
    return (
      <div className="container mx-auto p-6">
        <Card>
          <CardHeader>
            <CardTitle className="text-destructive">Error Loading Settings</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-muted-foreground">
              {error instanceof Error ? error.message : "Failed to load organization settings."}
            </p>
            <Button
              variant="outline"
              className="mt-4"
              onClick={() => navigate('/organizations')}
            >
              <ArrowLeft className="mr-2 h-4 w-4" />
              Back to Organizations
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="container mx-auto p-6 max-w-4xl">
      {/* Header */}
      <div className="flex items-center justify-between mb-6">
        <div className="flex items-center gap-4">
          <Link href={`/organizations/${organizationId}`}>
            <Button variant="ghost" size="icon">
              <ArrowLeft className="h-5 w-5" />
            </Button>
          </Link>
          <div>
            <div className="flex items-center gap-2">
              <Settings className="h-6 w-6" />
              <h1 className="text-3xl font-bold">Organization Settings</h1>
            </div>
            <p className="text-muted-foreground mt-1">{organization.name}</p>
          </div>
        </div>
      </div>

      <Form {...form}>
        <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-6">
          {/* Basic Organization Info */}
          <Card>
            <CardHeader>
              <CardTitle>Basic Information</CardTitle>
              <CardDescription>
                Update organization name, description, and location
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <FormField
                control={form.control}
                name="name"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Organization Name</FormLabel>
                    <FormControl>
                      <Input {...field} placeholder="Enter organization name" />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="description"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Description</FormLabel>
                    <FormControl>
                      <Textarea
                        {...field}
                        placeholder="Enter organization description (optional)"
                        value={field.value || ''}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="location"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Location</FormLabel>
                    <FormControl>
                      <Input
                        {...field}
                        placeholder="Enter location (optional)"
                        value={field.value || ''}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </CardContent>
          </Card>

          {/* Organization Type */}
          <Card>
            <CardHeader>
              <CardTitle>Organization Type</CardTitle>
              <CardDescription>
                Affects which metrics and benchmarks are available to your organization
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div role="group" aria-label="Organization Type">
                <FormField
                  control={form.control}
                  name="orgType"
                  render={({ field }) => (
                    <OrganizationTypeSelector field={field} />
                  )}
                />
              </div>
            </CardContent>
          </Card>

          {/* Feature Flags */}
          <Card>
            <CardHeader>
              <CardTitle>Feature Flags</CardTitle>
              <CardDescription>
                Control which features are enabled for this organization
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <FormField
                control={form.control}
                name="benchmarksEnabled"
                render={({ field }) => (
                  <FormItem className="flex flex-row items-center justify-between rounded-lg border p-4">
                    <div className="grid gap-y-0.5">
                      <FormLabel className="text-base">Benchmarks Feature</FormLabel>
                      <FormDescription>
                        Enable benchmark management for this organization
                      </FormDescription>
                    </div>
                    <FormControl>
                      <Switch
                        checked={field.value}
                        onCheckedChange={field.onChange}
                      />
                    </FormControl>
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="allowCustomBenchmarks"
                render={({ field }) => (
                  <FormItem className="flex flex-row items-center justify-between rounded-lg border p-4">
                    <div className="grid gap-y-0.5">
                      <FormLabel className="text-base">Custom Benchmarks</FormLabel>
                      <FormDescription>
                        Allow organization to create custom benchmarks (requires Benchmarks Feature enabled)
                      </FormDescription>
                    </div>
                    <FormControl>
                      <Switch
                        checked={field.value}
                        onCheckedChange={field.onChange}
                        disabled={!form.watch('benchmarksEnabled')}
                      />
                    </FormControl>
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="aiEnabledBySiteAdmin"
                render={({ field }) => (
                  <FormItem className="flex flex-row items-center justify-between rounded-lg border p-4">
                    <div className="grid gap-y-0.5">
                      <FormLabel className="text-base">Coaching Insights</FormLabel>
                      <FormDescription>
                        Allow coaches to generate AI insights in reports (Site Admin Only)
                      </FormDescription>
                    </div>
                    <FormControl>
                      <Switch
                        checked={field.value}
                        onCheckedChange={field.onChange}
                      />
                    </FormControl>
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="wellnessEnabled"
                render={({ field }) => (
                  <FormItem className="flex flex-row items-center justify-between rounded-lg border p-4">
                    <div className="grid gap-y-0.5">
                      <FormLabel className="text-base">Wellness Module</FormLabel>
                      <FormDescription>
                        Enable wellness questionnaires and health tracking for this organization
                      </FormDescription>
                    </div>
                    <FormControl>
                      <Switch
                        checked={field.value}
                        onCheckedChange={field.onChange}
                      />
                    </FormControl>
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="sprintFvEnabled"
                render={({ field }) => (
                  <FormItem className="flex flex-row items-center justify-between rounded-lg border p-4">
                    <div className="grid gap-y-0.5">
                      <FormLabel className="text-base">Sprint F-V Profiling</FormLabel>
                      <FormDescription>
                        {siteSettings?.sprintFvEnabled === false
                          ? 'Sprint F-V profiling must be enabled by a site administrator first'
                          : 'Enable JB Morin force-velocity sprint profiling for this organization'}
                      </FormDescription>
                    </div>
                    <FormControl>
                      <Switch
                        checked={field.value}
                        onCheckedChange={field.onChange}
                        disabled={siteSettings?.sprintFvEnabled === false}
                      />
                    </FormControl>
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="customMetricsEnabled"
                render={({ field }) => (
                  <FormItem className="flex flex-row items-center justify-between rounded-lg border p-4">
                    <div className="grid gap-y-0.5">
                      <FormLabel className="text-base">Custom Metrics</FormLabel>
                      <FormDescription>
                        Allow organization to create custom performance metrics (org-specific, not shared)
                      </FormDescription>
                    </div>
                    <FormControl>
                      <Switch
                        checked={field.value}
                        onCheckedChange={field.onChange}
                      />
                    </FormControl>
                  </FormItem>
                )}
              />
            </CardContent>
          </Card>

          {/* Organization Status */}
          <Card>
            <CardHeader>
              <CardTitle>Organization Status</CardTitle>
              <CardDescription>
                Deactivating an organization will prevent users from accessing it
              </CardDescription>
            </CardHeader>
            <CardContent>
              <FormField
                control={form.control}
                name="isActive"
                render={({ field }) => (
                  <FormItem className="flex flex-row items-center justify-between rounded-lg border p-4">
                    <div className="grid gap-y-0.5">
                      <FormLabel className="text-base">Active Status</FormLabel>
                      <FormDescription>
                        {field.value
                          ? "Organization is currently active"
                          : "Organization is currently deactivated"
                        }
                      </FormDescription>
                    </div>
                    <FormControl>
                      <Switch
                        checked={field.value}
                        onCheckedChange={field.onChange}
                      />
                    </FormControl>
                  </FormItem>
                )}
              />
            </CardContent>
          </Card>

          {/* COPPA / Minor Athletes */}
          <Card>
            <CardHeader>
              <CardTitle>COPPA / Minor Athletes</CardTitle>
              <CardDescription>
                Configure parental consent flow for athletes under 13. Required when your organization serves youth athletes.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              {isDisablingCoppa && (
                <Alert variant="destructive">
                  <AlertTriangle className="h-4 w-4" />
                  <AlertDescription>
                    Disabling COPPA will stop the parental consent flow for minor athletes. Existing consent records will be preserved, but new under-13 athletes will not be required to obtain parental consent.
                  </AlertDescription>
                </Alert>
              )}
              <FormField
                control={form.control}
                name="coppaEnabled"
                render={({ field }) => (
                  <FormItem className="flex flex-row items-center justify-between rounded-lg border p-4">
                    <div className="grid gap-y-0.5">
                      <FormLabel className="text-base">Enable Minor Athlete Consent Flow</FormLabel>
                      <FormDescription>
                        When enabled, athletes under 13 must obtain parental consent before using the platform.
                      </FormDescription>
                    </div>
                    <FormControl>
                      <Switch
                        checked={field.value ?? false}
                        onCheckedChange={field.onChange}
                      />
                    </FormControl>
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="coppaContactEmail"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>
                      COPPA Contact Email
                      {coppaEnabled && <span className="text-destructive ml-1">*</span>}
                    </FormLabel>
                    <FormDescription>
                      Email address parents can contact for privacy inquiries related to minor athletes in this organization.
                      {coppaEnabled && ' Required when the consent flow is enabled.'}
                    </FormDescription>
                    <FormControl>
                      <Input
                        type="email"
                        placeholder="privacy@yourorg.com"
                        {...field}
                        value={field.value ?? ''}
                        required={coppaEnabled === true}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </CardContent>
          </Card>

          {/* Form Actions */}
          <div className="flex items-center justify-end gap-4">
            <Link href={`/organizations/${organizationId}`}>
              <Button variant="outline" type="button">
                Cancel
              </Button>
            </Link>
            <Button
              type="submit"
              disabled={updateMutation.isPending}
            >
              {updateMutation.isPending ? (
                <>
                  <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white mr-2" />
                  Saving...
                </>
              ) : (
                <>
                  <Save className="mr-2 h-4 w-4" />
                  Save Changes
                </>
              )}
            </Button>
          </div>
        </form>
      </Form>
    </div>
  );
}
