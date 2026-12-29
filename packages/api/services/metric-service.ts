/**
 * Metric management service
 * Handles site-level metric catalog and organization-level metric enablement
 */

import { BaseService } from "./base-service";
import { insertSiteMetricSchema, updateSiteMetricSchema } from "@shared/schema";
import type {
  SiteMetric,
  InsertSiteMetric,
  UpdateSiteMetric,
  OrganizationMetric,
  UpdateOrganizationMetric,
} from "@shared/schema";
import { validateFormula, detectCircularDependencies } from "./formula-service";
import { getDerivedMetricCalculator } from "./derived-metric-calculator";
import { withAlternativeSources, alternativeKeysMissingFrom } from "@shared/derived-sources";
import { db } from "../db";
import { violatesDurationUnit, DURATION_UNIT_ERROR } from "@shared/duration-format";

export interface SiteMetricFilters {
  includeInactive?: boolean;
  orgType?: string; // Filter by organization type
}

export interface OrganizationMetricFilters {
  enabledOnly?: boolean;
}

export class MetricService extends BaseService {
  // ========================================================================
  // SITE METRICS (Site Admin Only)
  // ========================================================================

  /**
   * Get all site metrics (master catalog)
   * By default, only returns active metrics unless includeInactive is true
   * Supports organization type filtering when orgType is specified
   */
  async getSiteMetrics(
    requestingUserId: string,
    filters?: SiteMetricFilters
  ): Promise<SiteMetric[]> {
    try {
      // Site admins can see all metrics (including inactive)
      // Regular users only see active metrics
      const isSiteAdmin = await this.isSiteAdmin(requestingUserId);

      const allMetrics = await this.storage.getSiteMetrics({
        includeInactive: isSiteAdmin && filters?.includeInactive,
      });

      // If organization type filtering is requested, filter metrics
      if (filters?.orgType) {
        return allMetrics.filter(metric => {
          // If metric has no availableOrgTypes restriction, it's available to all org types
          if (!metric.availableOrgTypes || metric.availableOrgTypes.length === 0) {
            return true;
          }
          // Otherwise, check if the requested org type is in the allowed list
          return metric.availableOrgTypes.includes(filters.orgType as any);
        });
      }

      return allMetrics;
    } catch (error) {
      return this.handleError(error, "MetricService.getSiteMetrics");
    }
  }

  /**
   * Get a specific site metric by code
   */
  async getSiteMetric(code: string): Promise<SiteMetric | undefined> {
    try {
      return await this.storage.getSiteMetric(code);
    } catch (error) {
      return this.handleError(error, "MetricService.getSiteMetric");
    }
  }

  /**
   * Get site metrics filtered by the requesting organization's type
   */
  async getSiteMetricsForOrganization(
    organizationId: string,
    requestingUserId: string,
    filters?: Omit<SiteMetricFilters, 'orgType'>
  ): Promise<SiteMetric[]> {
    try {
      // Get the organization to determine its type
      const organization = await this.storage.getOrganization(organizationId);
      if (!organization) {
        throw new Error("Organization not found");
      }

      // Get metrics filtered by organization type
      return await this.getSiteMetrics(requestingUserId, {
        ...filters,
        orgType: organization.orgType,
      });
    } catch (error) {
      return this.handleError(error, "MetricService.getSiteMetricsForOrganization");
    }
  }

  /**
   * An anchorMetric must be one of the dependent metrics and resolve to an existing,
   * NON-derived site metric: the calculator's anchor gate requires a directly measured
   * (non-calculated) anchor row, so a derived anchor would delete every derived value.
   */
  private async validateAnchorMetric(anchorMetric: string | undefined, dependentMetrics: string[] | null): Promise<void> {
    if (!anchorMetric) return;
    const anchor = anchorMetric.toUpperCase();
    // null = the dependents are unknown (a malformed stored row): skip only the membership check
    if (dependentMetrics === null) {
      console.warn(`anchorMetric ${anchor}: dependentMetrics unavailable, skipping the membership check`);
    } else if (!dependentMetrics.some(d => d.toUpperCase() === anchor)) {
      throw new Error("anchorMetric must be one of the dependent metrics");
    }
    const row = await this.storage.getSiteMetric(anchor);
    if (!row) {
      throw new Error(`anchorMetric ${anchor} does not exist as a site metric`);
    }
    if (row.isDerived) {
      throw new Error(`anchorMetric ${anchor} is a derived metric; the anchor must be a directly measured metric`);
    }
  }

  private validatePairedInputConfig(config: InsertSiteMetric['auxiliaryInputConfig']): void {
    if (!config) return;
    // The only variables computePairedInputMeasurement supplies
    const formula = validateFormula(config.computeFormula, ['load', 'reps']);
    if (!formula.valid) {
      throw new Error(`Invalid computeFormula: ${formula.errors.join(', ')}`);
    }
    if (config.validationMin !== undefined && config.validationMax !== undefined && config.validationMin > config.validationMax) {
      throw new Error("validationMin cannot be greater than validationMax");
    }
  }

  /**
   * Create a new site metric (site admin only)
   */
  async createSiteMetric(
    metricData: InsertSiteMetric,
    requestingUserId: string
  ): Promise<SiteMetric> {
    try {
      // Verify permissions
      if (!(await this.isSiteAdmin(requestingUserId))) {
        throw new Error("Unauthorized: Only site administrators can create metrics");
      }

      // Validate input
      const validatedData = insertSiteMetricSchema.parse(metricData);
      this.validatePairedInputConfig(validatedData.auxiliaryInputConfig);

      // Check for duplicate code
      const existing = await this.storage.getSiteMetric(validatedData.code);
      if (existing) {
        throw new Error(`Metric with code ${validatedData.code} already exists`);
      }

      // DERIVED METRIC VALIDATION
      // If metric is being created as derived, validate formula requirements
      if (validatedData.isDerived === true) {
        if (!validatedData.formula || validatedData.formula.trim() === '') {
          throw new Error("Formula is required for derived metrics");
        }

        // Get all available metric codes (excluding this one since it's being created)
        const allMetrics = await this.storage.getSiteMetrics({ includeInactive: false });
        const availableCodes = allMetrics.map(m => m.code);

        // Validate formula syntax
        const formulaValidation = validateFormula(validatedData.formula, availableCodes);
        if (!formulaValidation.valid) {
          throw new Error(`Invalid formula: ${formulaValidation.errors.join(', ')}`);
        }

        // Set dependentMetrics from formula validation if not explicitly provided
        if (!validatedData.dependentMetrics || validatedData.dependentMetrics.length === 0) {
          validatedData.dependentMetrics = formulaValidation.referencedMetrics;
        }
        // The schema skipped this check when dependentMetrics came from the formula: a key that is no dependent never feeds it
        const orphaned = alternativeKeysMissingFrom(validatedData.dependentMetrics, validatedData.calculationConfig);
        if (orphaned.length > 0) {
          throw new Error(`alternativeSources key ${orphaned.join(', ')} must be one of the dependent metrics`);
        }
        // The admin form sends the formula's metrics only: keep the alternative source codes listed too
        validatedData.dependentMetrics = withAlternativeSources(validatedData.dependentMetrics, validatedData.calculationConfig);

        // Check for circular dependencies
        // Create a hypothetical metric list with the new metric
        const hypotheticalMetrics = [
          ...allMetrics.map(m => ({
            code: m.code,
            dependentMetrics: m.dependentMetrics || []
          })),
          {
            code: validatedData.code,
            dependentMetrics: validatedData.dependentMetrics || []
          }
        ];

        const circularCheck = detectCircularDependencies(hypotheticalMetrics);
        // Only block if THIS metric is involved in the circular dependency
        // Pre-existing circular dependencies in other metrics shouldn't block unrelated creates
        if (circularCheck.hasCircular && circularCheck.cycle?.includes(validatedData.code)) {
          throw new Error(`Circular dependency detected: ${circularCheck.cycle?.join(' → ')}`);
        }
      }

      if (violatesDurationUnit(validatedData)) throw new Error(DURATION_UNIT_ERROR);

      // Create metric
      await this.validateAnchorMetric(validatedData.calculationConfig?.anchorMetric, validatedData.dependentMetrics ?? []);

      const metric = await this.storage.createSiteMetric(validatedData, requestingUserId);

      // Invalidate metric config cache so new metric is picked up immediately
      const calculator = getDerivedMetricCalculator(db);
      calculator.invalidateCache(metric.code);

      // Audit log
      try {
        await this.storage.createAuditLog({
          userId: requestingUserId,
          action: 'metric_created',
          resourceType: 'site_metric',
          resourceId: metric.code,
          details: JSON.stringify({
            code: metric.code,
            label: metric.label,
            category: metric.category,
          }),
          ipAddress: null,
          userAgent: null,
        });
      } catch (auditError) {
        // Log audit failure but don't fail the operation
        console.error('CRITICAL: Failed to create audit log for metric_created:', {
          error: auditError,
          userId: requestingUserId,
          resourceId: metric.code,
        });
      }

      return metric;
    } catch (error) {
      return this.handleError(error, "MetricService.createSiteMetric");
    }
  }

  /**
   * Update an existing site metric (site admin only)
   */
  async updateSiteMetric(
    code: string,
    metricData: Partial<UpdateSiteMetric>,
    requestingUserId: string
  ): Promise<SiteMetric> {
    try {
      // Verify permissions
      if (!(await this.isSiteAdmin(requestingUserId))) {
        throw new Error("Unauthorized: Only site administrators can update metrics");
      }

      // Validate input
      const validatedData = updateSiteMetricSchema.parse(metricData);
      this.validatePairedInputConfig(validatedData.auxiliaryInputConfig);

      // Paired-input and derived are exclusive; the schema only sees this patch
      if (validatedData.auxiliaryInputConfig || validatedData.isDerived === true) {
        const stored = await this.storage.getSiteMetric(code);
        const paired = validatedData.auxiliaryInputConfig !== undefined
          ? validatedData.auxiliaryInputConfig
          : stored?.auxiliaryInputConfig;
        if (paired && (validatedData.isDerived ?? stored?.isDerived)) {
          throw new Error('A derived metric cannot have a paired-input config');
        }
      }

      // DERIVED METRIC VALIDATION
      // If metric is being marked as derived, validate formula requirements
      if (validatedData.isDerived === true) {
        if (!validatedData.formula || validatedData.formula.trim() === '') {
          throw new Error("Formula is required for derived metrics");
        }

        // Get all available metric codes (excluding this one to allow self-updates)
        const allMetrics = await this.storage.getSiteMetrics({ includeInactive: false });
        const availableCodes = allMetrics
          .map(m => m.code)
          .filter(c => c !== code);

        // Validate formula syntax
        const formulaValidation = validateFormula(validatedData.formula, availableCodes);
        if (!formulaValidation.valid) {
          throw new Error(`Invalid formula: ${formulaValidation.errors.join(', ')}`);
        }

        // Set dependentMetrics from formula validation if not explicitly provided
        if (validatedData.dependentMetrics === undefined) {
          validatedData.dependentMetrics = formulaValidation.referencedMetrics;
        }

        // A patch without calculationConfig keeps the stored one; a default is only for a metric that has none
        // (required by DB constraint). Resetting it would also drop options such as alternativeSources.
        const existingMetric = await this.storage.getSiteMetric(code);
        if (!validatedData.calculationConfig) {
          validatedData.calculationConfig = existingMetric?.calculationConfig ?? {
            dateMatchStrategy: 'same_date',
            missingSourceBehavior: 'skip',
          };
        }

        // The admin form sends the formula's metrics only: keep the alternative source codes of the config listed too
        // (dependentMetrics is always set here: from the patch, else from the formula, so a config-only patch is checked too)
        if (validatedData.dependentMetrics) {
          // The schema only sees this patch; a stored config may name a key the patch's dependents no longer have
          const orphaned = alternativeKeysMissingFrom(validatedData.dependentMetrics, validatedData.calculationConfig);
          if (orphaned.length > 0) {
            throw new Error(`alternativeSources key ${orphaned.join(', ')} must be one of the dependent metrics`);
          }
          validatedData.dependentMetrics = withAlternativeSources(validatedData.dependentMetrics, validatedData.calculationConfig);
        }

        // Check for circular dependencies
        // Create a hypothetical metric list with the updated metric
        const hypotheticalMetrics = allMetrics
          .map(m => m.code === code ? {
            code: code,
            dependentMetrics: validatedData.dependentMetrics || []
          } : {
            code: m.code,
            dependentMetrics: m.dependentMetrics || []
          });

        const circularCheck = detectCircularDependencies(hypotheticalMetrics);
        // Only block if THIS metric is involved in the circular dependency
        // Pre-existing circular dependencies in other metrics shouldn't block unrelated updates
        if (circularCheck.hasCircular && circularCheck.cycle?.includes(code)) {
          throw new Error(`Circular dependency detected: ${circularCheck.cycle?.join(' → ')}`);
        }
      }

      // The schema can only check anchorMetric against dependentMetrics sent in the same patch;
      // when the patch has none, check against the stored ones.
      if (validatedData.calculationConfig?.anchorMetric) {
        // Dependents supplied by the patch are checked strictly; otherwise use the stored ones
        // (null/empty stored dependents are treated as unknown rather than blocking the patch).
        // undefined = not in the patch, so the stored dependents are used; an explicit [] counts as
        // supplied and fails the membership check.
        let dependents: string[] | null = validatedData.dependentMetrics ?? null;
        if (!validatedData.dependentMetrics) {
          const stored = (await this.storage.getSiteMetric(code))?.dependentMetrics;
          dependents = stored && stored.length > 0 ? stored : null;
        }
        await this.validateAnchorMetric(validatedData.calculationConfig.anchorMetric, dependents);
      }

      if (validatedData.displayFormat !== undefined || validatedData.unit !== undefined) {
        const stored = await this.storage.getSiteMetric(code);
        if (stored && violatesDurationUnit({
          unit: validatedData.unit ?? stored.unit,
          displayFormat: validatedData.displayFormat ?? stored.displayFormat,
        })) {
          throw new Error(DURATION_UNIT_ERROR);
        }
      }

      // Update metric
      const metric = await this.storage.updateSiteMetric(code, validatedData);

      // Invalidate metric config cache to ensure updates are reflected immediately
      // This is critical if metricType (higher_is_better vs lower_is_better) changed
      const calculator = getDerivedMetricCalculator(db);
      calculator.invalidateCache(metric.code);

      // Audit log
      try {
        await this.storage.createAuditLog({
          userId: requestingUserId,
          action: 'metric_updated',
          resourceType: 'site_metric',
          resourceId: code,
          details: JSON.stringify({
            changes: validatedData,
          }),
          ipAddress: null,
          userAgent: null,
        });
      } catch (auditError) {
        console.error('CRITICAL: Failed to create audit log for metric_updated:', {
          error: auditError,
          userId: requestingUserId,
          resourceId: code,
        });
      }

      return metric;
    } catch (error) {
      return this.handleError(error, "MetricService.updateSiteMetric");
    }
  }

  /**
   * Toggle metric active status (site admin only)
   * Disabling a metric hides it from all organizations but preserves measurement data
   */
  async toggleSiteMetricStatus(
    code: string,
    isActive: boolean,
    requestingUserId: string
  ): Promise<SiteMetric> {
    try {
      // Verify permissions
      if (!(await this.isSiteAdmin(requestingUserId))) {
        throw new Error("Unauthorized: Only site administrators can toggle metric status");
      }

      // Check if metric exists
      const metric = await this.storage.getSiteMetric(code);
      if (!metric) {
        throw new Error(`Metric with code ${code} not found`);
      }

      // Update status
      const updated = await this.storage.toggleSiteMetricStatus(code, isActive);

      // Invalidate metric config cache when status changes
      // Inactive metrics should not be cached
      const calculator = getDerivedMetricCalculator(db);
      calculator.invalidateCache(code);

      // Audit log
      try {
        await this.storage.createAuditLog({
          userId: requestingUserId,
          action: isActive ? 'metric_enabled' : 'metric_disabled',
          resourceType: 'site_metric',
          resourceId: code,
          details: JSON.stringify({
            code,
            label: metric.label,
            isActive,
          }),
          ipAddress: null,
          userAgent: null,
        });
      } catch (auditError) {
        console.error('CRITICAL: Failed to create audit log for metric status toggle:', {
          error: auditError,
          userId: requestingUserId,
          resourceId: code,
          action: isActive ? 'metric_enabled' : 'metric_disabled',
        });
      }

      return updated;
    } catch (error) {
      return this.handleError(error, "MetricService.toggleSiteMetricStatus");
    }
  }

  /**
   * Delete a site metric (site admin only)
   * Only allowed if metric has no measurement data and is not a system default
   */
  async deleteSiteMetric(code: string, requestingUserId: string): Promise<void> {
    try {
      // Verify permissions
      if (!(await this.isSiteAdmin(requestingUserId))) {
        throw new Error("Unauthorized: Only site administrators can delete metrics");
      }

      // Get metric details for audit log
      const metric = await this.storage.getSiteMetric(code);
      if (!metric) {
        throw new Error(`Metric with code ${code} not found`);
      }

      // Delete metric (storage layer handles validation)
      await this.storage.deleteSiteMetric(code);

      // Invalidate metric config cache after deletion
      const calculator = getDerivedMetricCalculator(db);
      calculator.invalidateCache(code);

      // Audit log
      try {
        await this.storage.createAuditLog({
          userId: requestingUserId,
          action: 'metric_deleted',
          resourceType: 'site_metric',
          resourceId: code,
          details: JSON.stringify({
            code,
            label: metric.label,
            category: metric.category,
          }),
          ipAddress: null,
          userAgent: null,
        });
      } catch (auditError) {
        console.error('CRITICAL: Failed to create audit log for metric_deleted:', {
          error: auditError,
          userId: requestingUserId,
          resourceId: code,
        });
      }
    } catch (error) {
      return this.handleError(error, "MetricService.deleteSiteMetric");
    }
  }

  // ========================================================================
  // ORGANIZATION METRICS (Org Admin + Site Admin)
  // ========================================================================

  /**
   * Get all metrics enabled for an organization
   * Returns metrics with their site metric details
   */
  async getOrganizationMetrics(
    organizationId: string,
    requestingUserId: string,
    filters?: OrganizationMetricFilters
  ): Promise<(OrganizationMetric & { siteMetric: SiteMetric })[]> {
    try {
      // Verify access to organization
      const isSiteAdmin = await this.isSiteAdmin(requestingUserId);
      if (!isSiteAdmin) {
        const hasAccess = await this.validateOrganizationAccess(
          requestingUserId,
          organizationId,
          false
        );
        if (!hasAccess) {
          throw new Error(`Unauthorized: No access to organization ${organizationId}`);
        }
      }

      return await this.storage.getOrganizationMetrics(organizationId, filters);
    } catch (error) {
      return this.handleError(error, "MetricService.getOrganizationMetrics");
    }
  }

  /**
   * Enable a metric for an organization (org admin or site admin)
   */
  async enableMetricForOrganization(
    organizationId: string,
    metricCode: string,
    requestingUserId: string
  ): Promise<OrganizationMetric> {
    try {
      // Verify access to organization
      const isSiteAdmin = await this.isSiteAdmin(requestingUserId);
      if (!isSiteAdmin) {
        const hasAccess = await this.validateOrganizationAccess(
          requestingUserId,
          organizationId,
          false
        );
        if (!hasAccess) {
          throw new Error(`Unauthorized: No access to organization ${organizationId}`);
        }
      }

      // Verify metric exists and is active
      const metric = await this.storage.getSiteMetric(metricCode);
      if (!metric) {
        throw new Error(`Metric with code ${metricCode} not found`);
      }
      if (!metric.isActive) {
        throw new Error(`Metric ${metricCode} is not active and cannot be enabled for organizations`);
      }

      // Enable metric
      const orgMetric = await this.storage.enableMetricForOrganization(organizationId, metricCode);

      // Audit log
      try {
        await this.storage.createAuditLog({
          userId: requestingUserId,
          action: 'org_metric_enabled',
          resourceType: 'organization',
          resourceId: organizationId,
          details: JSON.stringify({
            metricCode,
            metricLabel: metric.label,
          }),
          ipAddress: null,
          userAgent: null,
        });
      } catch (auditError) {
        console.error('CRITICAL: Failed to create audit log for org_metric_enabled:', {
          error: auditError,
          userId: requestingUserId,
          organizationId,
          metricCode,
        });
      }

      return orgMetric;
    } catch (error) {
      return this.handleError(error, "MetricService.enableMetricForOrganization");
    }
  }

  /**
   * Disable a metric for an organization (org admin or site admin)
   * Does NOT delete measurement data, only hides metric from future use
   */
  async disableMetricForOrganization(
    organizationId: string,
    metricCode: string,
    requestingUserId: string
  ): Promise<OrganizationMetric> {
    try {
      // Verify access to organization
      const isSiteAdmin = await this.isSiteAdmin(requestingUserId);
      if (!isSiteAdmin) {
        const hasAccess = await this.validateOrganizationAccess(
          requestingUserId,
          organizationId,
          false
        );
        if (!hasAccess) {
          throw new Error(`Unauthorized: No access to organization ${organizationId}`);
        }
      }

      // Disable metric
      const orgMetric = await this.storage.disableMetricForOrganization(organizationId, metricCode);

      // Get metric details for audit log
      const metric = await this.storage.getSiteMetric(metricCode);

      // Audit log
      try {
        await this.storage.createAuditLog({
          userId: requestingUserId,
          action: 'org_metric_disabled',
          resourceType: 'organization',
          resourceId: organizationId,
          details: JSON.stringify({
            metricCode,
            metricLabel: metric?.label || metricCode,
          }),
          ipAddress: null,
          userAgent: null,
        });
      } catch (auditError) {
        console.error('CRITICAL: Failed to create audit log for org_metric_disabled:', {
          error: auditError,
          userId: requestingUserId,
          organizationId,
          metricCode,
        });
      }

      return orgMetric;
    } catch (error) {
      return this.handleError(error, "MetricService.disableMetricForOrganization");
    }
  }

  /**
   * Update organization metric settings (org admin or site admin)
   * Allows customizing display order and custom labels
   */
  async updateOrganizationMetric(
    organizationId: string,
    metricCode: string,
    data: Partial<UpdateOrganizationMetric>,
    requestingUserId: string
  ): Promise<OrganizationMetric> {
    try {
      // Verify access to organization
      const isSiteAdmin = await this.isSiteAdmin(requestingUserId);
      if (!isSiteAdmin) {
        const hasAccess = await this.validateOrganizationAccess(
          requestingUserId,
          organizationId,
          false
        );
        if (!hasAccess) {
          throw new Error(`Unauthorized: No access to organization ${organizationId}`);
        }
      }

      // Update metric settings
      const orgMetric = await this.storage.updateOrganizationMetric(
        organizationId,
        metricCode,
        data
      );

      // Audit log
      try {
        await this.storage.createAuditLog({
          userId: requestingUserId,
          action: 'org_metric_updated',
          resourceType: 'organization',
          resourceId: organizationId,
          details: JSON.stringify({
            metricCode,
            changes: data,
          }),
          ipAddress: null,
          userAgent: null,
        });
      } catch (auditError) {
        console.error('CRITICAL: Failed to create audit log for org_metric_updated:', {
          error: auditError,
          userId: requestingUserId,
          organizationId,
          metricCode,
        });
      }

      return orgMetric;
    } catch (error) {
      return this.handleError(error, "MetricService.updateOrganizationMetric");
    }
  }

  /**
   * Bulk enable multiple metrics for an organization (org admin or site admin)
   * Useful for initial setup or enabling multiple metrics at once
   */
  async bulkEnableMetricsForOrganization(
    organizationId: string,
    metricCodes: string[],
    requestingUserId: string
  ): Promise<OrganizationMetric[]> {
    try {
      // Verify access to organization
      const isSiteAdmin = await this.isSiteAdmin(requestingUserId);
      if (!isSiteAdmin) {
        const hasAccess = await this.validateOrganizationAccess(
          requestingUserId,
          organizationId,
          false
        );
        if (!hasAccess) {
          throw new Error(`Unauthorized: No access to organization ${organizationId}`);
        }
      }

      // Bulk enable (validation and transaction handling in storage layer)
      const results = await this.storage.bulkEnableMetricsForOrganization(
        organizationId,
        metricCodes
      );

      // Audit log
      try {
        await this.storage.createAuditLog({
          userId: requestingUserId,
          action: 'org_metrics_bulk_enabled',
          resourceType: 'organization',
          resourceId: organizationId,
          details: JSON.stringify({
            metricCodes,
            count: metricCodes.length,
          }),
          ipAddress: null,
          userAgent: null,
        });
      } catch (auditError) {
        console.error('CRITICAL: Failed to create audit log for org_metrics_bulk_enabled:', {
          error: auditError,
          userId: requestingUserId,
          organizationId,
          metricCodes,
        });
      }

      return results;
    } catch (error) {
      return this.handleError(error, "MetricService.bulkEnableMetricsForOrganization");
    }
  }

  /**
   * Enable and disable many metrics for an organization in one request (org admin or site admin)
   */
  async bulkUpdateMetricsForOrganization(
    organizationId: string,
    changes: { enable: string[]; disable: string[] },
    requestingUserId: string
  ): Promise<OrganizationMetric[]> {
    try {
      const isSiteAdmin = await this.isSiteAdmin(requestingUserId);
      if (!isSiteAdmin) {
        const hasAccess = await this.validateOrganizationAccess(
          requestingUserId,
          organizationId,
          false
        );
        if (!hasAccess) {
          throw new Error(`Unauthorized: No access to organization ${organizationId}`);
        }
      }

      const results = await this.storage.bulkUpdateMetricsForOrganization(organizationId, changes);

      try {
        await this.storage.createAuditLog({
          userId: requestingUserId,
          action: 'org_metrics_bulk_updated',
          resourceType: 'organization',
          resourceId: organizationId,
          details: JSON.stringify(changes),
          ipAddress: null,
          userAgent: null,
        });
      } catch (auditError) {
        console.error('CRITICAL: Failed to create audit log for org_metrics_bulk_updated:', {
          error: auditError,
          userId: requestingUserId,
          organizationId,
          changes,
        });
      }

      return results;
    } catch (error) {
      return this.handleError(error, "MetricService.bulkUpdateMetricsForOrganization");
    }
  }
}

export const metricService = new MetricService();
