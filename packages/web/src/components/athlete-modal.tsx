import type { z } from "zod";
import { useEffect, useState, useMemo } from "react";
import { format } from "date-fns";
import { useForm, useFieldArray } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient, useQuery } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Checkbox } from "@/components/ui/checkbox";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { insertAthleteSchema, Gender, type InsertAthlete, type User, type Team } from "@shared/schema";
import { Plus, Trash2, Mail, Phone, Trophy, Users, X } from "lucide-react";
import { isOwnBirthDateLocked, OWN_BIRTH_DATE_LOCKED_MESSAGE } from "@shared/coppa-utils";
import { useAuth } from "@/lib/auth";
import { useContextualLabels } from "@/hooks/useContextualLabels";
import { useSports, usePositionsForSports } from "@/lib/sports-api";

interface AthleteModalProps {
  isOpen: boolean;
  onClose: () => void;
  athlete: (User & { teams: Team[] }) | null;
}

export default function AthleteModal({ isOpen, onClose, athlete }: AthleteModalProps) {
  const labels = useContextualLabels();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { user, organizationContext } = useAuth();
  const isEditing = !!athlete;
  const birthDateLocked = !!athlete && user?.id === athlete.id && isOwnBirthDateLocked(athlete, null);
  // Only a birth year on file: a minor may enter the date once, but only in that year ("" is in no year)
  const birthYearHint = !!athlete && user?.id === athlete.id && !athlete.birthDate && isOwnBirthDateLocked(athlete, "");
  const [selectedTeamIds, setSelectedTeamIds] = useState<string[]>([]);
  const [showCreateTeam, setShowCreateTeam] = useState(false);
  const [newTeamName, setNewTeamName] = useState("");
  const [newTeamLevel, setNewTeamLevel] = useState<"Club" | "HS" | "College">("Club");

  // Fetch available sports from the API
  const { data: sports = [], isLoading: sportsLoading } = useSports();

  const form = useForm<z.input<typeof insertAthleteSchema>, unknown, InsertAthlete>({
    resolver: zodResolver(insertAthleteSchema),
    defaultValues: {
      firstName: "",
      lastName: "",
      emails: [],
      birthDate: "",
      graduationYear: new Date().getFullYear() + 3,
      school: "",
      sports: [],
      positions: [],
      phoneNumbers: [],
      gender: undefined,
      parentEmail: null,
    },
  });

  const {
    fields: emailFields,
    append: appendEmail,
    remove: removeEmail,
  } = useFieldArray({
    control: form.control,
    name: "emails" as never,
  });
  
  const {
    fields: phoneFields,
    append: appendPhone,
    remove: removePhone,
  } = useFieldArray({
    control: form.control,
    name: "phoneNumbers" as never,
  });
  
  const {
    fields: sportsFields,
    append: appendSport,
    remove: removeSport,
  } = useFieldArray({
    control: form.control,
    name: "sports" as never,
  });

  // Watch selected sports to fetch their positions
  const watchedSports = form.watch("sports") || [];
  const selectedSportCodes = useMemo(() =>
    watchedSports.filter((s: string) => s && s.trim() !== ""),
    [watchedSports]
  );

  // Fetch positions for all selected sports
  const { data: positionsByCode = {}, isLoading: positionsLoading } = usePositionsForSports(selectedSportCodes);

  // Fetch teams for the user's organization
  const { data: teams = [] } = useQuery({
    queryKey: ["/api/teams", organizationContext],
    queryFn: async () => {
      const url = organizationContext
        ? `/api/teams?organizationId=${organizationContext}`
        : `/api/teams`;
      const response = await fetch(url);
      if (!response.ok) throw new Error('Failed to fetch teams');
      return response.json();
    },
    enabled: isOpen,
  });

  useEffect(() => {
    if (athlete) {
      form.reset({
        firstName: athlete.firstName,
        lastName: athlete.lastName,
        emails: athlete.emails || [],
        birthDate: athlete.birthDate || "",
        graduationYear: athlete.graduationYear || undefined,
        school: athlete.school || "",
        // Accept any sport codes - no longer filtering to just "Soccer"
        sports: (athlete.sports || []).filter((s): s is string => typeof s === "string" && s.trim() !== ""),
        // Accept any position codes - no longer filtering to just F/M/D/GK
        positions: (athlete.positions || []).filter((p): p is string => typeof p === "string" && p.trim() !== ""),
        phoneNumbers: athlete.phoneNumbers || [],
        gender: athlete.gender || undefined,
        parentEmail: athlete.parentEmail ?? null,
      });
      setSelectedTeamIds(athlete.teams?.map(t => t.id) || []);
    } else {
      form.reset({
        firstName: "",
        lastName: "",
        emails: [],
        birthDate: "",
        graduationYear: new Date().getFullYear() + 3,
        school: "",
        sports: [],
        positions: [],
        phoneNumbers: [],
        gender: undefined,
        parentEmail: null,
      });
      setSelectedTeamIds([]);
    }
    setShowCreateTeam(false);
    setNewTeamName("");
  }, [athlete, form]);

  const createTeamMutation = useMutation({
    mutationFn: async (teamData: { name: string; level: string; organizationId: string }) => {
      const response = await apiRequest("POST", "/api/teams", teamData);
      if (!response.ok) {
        const errorData = await response.json();
        throw new Error(errorData.message || "Failed to create team");
      }
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/teams"] });
    },
  });

  const createAthleteMutation = useMutation({
    mutationFn: async (data: { athleteData: InsertAthlete; teamIds: string[] }) => {
      // Create athlete
      // Create the athlete in the organization being viewed (the API checks the caller manages it)
      const response = await apiRequest("POST", "/api/athletes", {
        ...data.athleteData,
        ...(organizationContext ? { organizationId: organizationContext } : {}),
      });
      if (!response.ok) {
        const errorData = await response.json();
        throw new Error(errorData.message || "Failed to create athlete");
      }
      const athlete = await response.json();

      // BUGFIX: Explicitly add athlete to organization when assigning to teams
      // This ensures organization membership is not solely reliant on team assignment
      if (data.teamIds.length > 0 && organizationContext) {
        try {
          const orgResponse = await apiRequest("POST", `/api/organizations/${organizationContext}/add-users`, {
            userIds: [athlete.id],
            role: "athlete"
          });
          if (!orgResponse.ok) {
            console.error(`Failed to add athlete to organization ${organizationContext}`);
          }
        } catch (error) {
          console.error(`Error adding athlete to organization:`, error);
          // Don't fail - the server-side POST /api/athletes already adds to org
        }
      }

      // Add athlete to teams - collect errors for better reporting
      const teamErrors: string[] = [];
      if (data.teamIds.length > 0) {
        for (const teamId of data.teamIds) {
          try {
            const teamResponse = await apiRequest("POST", `/api/teams/${teamId}/add-athletes`, {
              athleteIds: [athlete.id]
            });
            // apiRequest throws on a non-2xx status; a 200 can still report a per-athlete failure
            const result = await teamResponse.json();
            if (result.errorCount > 0) {
              teamErrors.push(`Team assignment failed: ${result.errors?.[0]?.message || 'Unknown error'}`);
            }
          } catch (error) {
            teamErrors.push(`Error adding athlete to team: ${error instanceof Error ? error.message : 'Unknown error'}`);
          }
        }
      }

      // Return athlete with any team assignment errors
      if (teamErrors.length > 0) {
        return { ...athlete, teamErrors };
      }
      return athlete;
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["/api/athletes"] });
      queryClient.invalidateQueries({ queryKey: ["/api/teams"] });
      queryClient.invalidateQueries({ queryKey: ["/api/analytics/dashboard"] });
      queryClient.invalidateQueries({ queryKey: ["/api/search/global"] });

      // IMPROVED ERROR HANDLING: Show team assignment warnings if present
      if (data.teamErrors && data.teamErrors.length > 0) {
        toast({
          title: `${labels.athlete} created with warnings`,
          description: `${labels.athlete} created successfully, but some ${labels.team.toLowerCase()} assignments failed: ${data.teamErrors.join(', ')}`,
          variant: "default",
        });
      } else {
        toast({
          title: "Success",
          description: `${labels.athlete} created successfully`,
        });
      }

      onClose();
      form.reset({
        firstName: "",
        lastName: "",
        emails: [],
        birthDate: "",
        graduationYear: new Date().getFullYear() + 3,
        school: "",
        sports: [],
        positions: [],
        phoneNumbers: [],
        gender: undefined,
        parentEmail: null,
      });
      setSelectedTeamIds([]);
    },
    onError: (error: Error) => {
      toast({
        title: "Error",
        description: error.message || `Failed to create ${labels.athlete.toLowerCase()}`,
        variant: "destructive",
      });
    },
  });

  const updateAthleteMutation = useMutation({
    mutationFn: async (data: InsertAthlete) => {
      const response = await apiRequest("PUT", `/api/athletes/${athlete!.id}`, data);
      if (!response.ok) {
        const errorData = await response.json();
        throw new Error(errorData.message || "Failed to update athlete");
      }
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/athletes"] });
      queryClient.invalidateQueries({ queryKey: ["/api/analytics/dashboard"] });
      queryClient.invalidateQueries({ queryKey: ["/api/athletes", athlete?.id] });
      queryClient.invalidateQueries({ queryKey: ["/api/search/global"] });
      toast({
        title: "Success",
        description: "Athlete updated successfully",
      });
      onClose();
    },
    onError: (error: Error) => {
      toast({
        title: "Error",
        description: error.message || "Failed to update athlete",
        variant: "destructive",
      });
    },
  });

  const onSubmit = async (data: InsertAthlete) => {
    // Validate birth date is required
    if (!data.birthDate || data.birthDate.trim() === "") {
      toast({
        title: "Error",
        description: "Birth date is required",
        variant: "destructive",
      });
      return;
    }

    // Filter out empty emails and ensure at least one email exists
    const filteredEmails = data.emails?.filter(email => email.trim() !== "") || [];
    if (filteredEmails.length === 0) {
      toast({
        title: "Error",
        description: "At least one email address is required",
        variant: "destructive",
      });
      return;
    }

    // Filter out empty phone numbers
    const filteredPhones = data.phoneNumbers?.filter(phone => phone.trim() !== "") || [];

    const submissionData = {
      ...data,
      emails: filteredEmails,
      phoneNumbers: filteredPhones,
    };

    if (isEditing) {
      updateAthleteMutation.mutate(submissionData);
    } else {
      // Handle new team creation if needed
      let teamIdsToAssign = [...selectedTeamIds];

      if (showCreateTeam && newTeamName.trim()) {
        if (!organizationContext) {
          toast({
            title: "Error",
            description: "Organization context required to create team",
            variant: "destructive",
          });
          return;
        }

        try {
          const newTeam = await createTeamMutation.mutateAsync({
            name: newTeamName.trim(),
            level: newTeamLevel,
            organizationId: organizationContext,
          });
          teamIdsToAssign.push(newTeam.id);
        } catch (error) {
          toast({
            title: "Error",
            description: `Failed to create new ${labels.team.toLowerCase()}`,
            variant: "destructive",
          });
          return;
        }
      }

      createAthleteMutation.mutate({
        athleteData: submissionData,
        teamIds: teamIdsToAssign,
      });
    }
  };

  const isPending = createAthleteMutation.isPending || updateAthleteMutation.isPending;

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent className="max-w-4xl w-full p-0 h-[90vh] max-h-[90vh] overflow-hidden flex flex-col">
        <div className="px-6 pt-6 pb-4 border-b shrink-0">
          <DialogHeader>
            <DialogTitle>{isEditing ? `Edit ${labels.athlete}` : `Add New ${labels.athlete}`}</DialogTitle>
            <DialogDescription>
              {isEditing ? `Update ${labels.athlete.toLowerCase()} information below.` : `Add a new ${labels.athlete.toLowerCase()} to your ${labels.team.toLowerCase()} by filling out the form below.`}
            </DialogDescription>
          </DialogHeader>
        </div>

        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="flex flex-1 min-h-0 flex-col">
          <ScrollArea className="flex-1 min-h-0">
            <div className="px-6 py-4">
              <div className="space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <FormField
                control={form.control}
                name="firstName"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>
                      First Name <span className="text-red-500">*</span>
                    </FormLabel>
                    <FormControl>
                      <Input 
                        {...field} 
                        placeholder="First name"
                        disabled={isPending}
                        data-testid="input-athlete-firstname"
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="lastName"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>
                      Last Name <span className="text-red-500">*</span>
                    </FormLabel>
                    <FormControl>
                      <Input 
                        {...field} 
                        placeholder="Last name"
                        disabled={isPending}
                        data-testid="input-athlete-lastname"
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>


            <div className="grid grid-cols-3 gap-4">
              <FormField
                control={form.control}
                name="birthDate"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>
                      Birth Date <span className="text-red-500">*</span>
                    </FormLabel>
                    <FormControl>
                      <Input
                        {...field}
                        type="date"
                        min="1900-01-01"
                        disabled={isPending}
                        readOnly={birthDateLocked}
                        {...((birthDateLocked || birthYearHint) && { "aria-describedby": "birthdate-locked-note" })}
                        className={birthDateLocked ? "bg-muted" : undefined}
                        data-testid="input-athlete-birthdate"
                        value={field.value || ""}
                        placeholder="YYYY-MM-DD"
                        max={format(new Date(), 'yyyy-MM-dd')} // Prevent future dates
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="graduationYear"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Graduation Year</FormLabel>
                    <FormControl>
                      <Input 
                        {...field} 
                        type="number"
                        min="2020"
                        max="2035"
                        disabled={isPending}
                        onChange={(e) => field.onChange(e.target.value ? parseInt(e.target.value) : undefined)}
                        data-testid="input-athlete-graduationyear"
                        value={typeof field.value === "number" ? field.value : ""}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="gender"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Gender</FormLabel>
                    <Select 
                      value={field.value || ""} 
                      onValueChange={field.onChange}
                      disabled={isPending}
                    >
                      <FormControl>
                        <SelectTrigger data-testid="select-athlete-gender" aria-label="Select athlete gender">
                          <SelectValue placeholder="Select gender..." />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        <SelectItem value={Gender.MALE}>{Gender.MALE}</SelectItem>
                        <SelectItem value={Gender.FEMALE}>{Gender.FEMALE}</SelectItem>
                        <SelectItem value={Gender.NOT_SPECIFIED}>{Gender.NOT_SPECIFIED}</SelectItem>
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>
            {birthDateLocked && (
              <p id="birthdate-locked-note" className="text-sm text-muted-foreground">{OWN_BIRTH_DATE_LOCKED_MESSAGE}.</p>
            )}
            {birthYearHint && (
              <p id="birthdate-locked-note" className="text-sm text-muted-foreground">Your birth date must be in {athlete.birthYear}, the birth year on file.</p>
            )}


            <FormField
              control={form.control}
              name="school"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>School</FormLabel>
                  <FormControl>
                    <Input 
                      {...field}
                      value={field.value || ""}
                      placeholder="School name (optional)"
                      disabled={isPending}
                      data-testid="input-athlete-school"
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            {/* Sports */}
            <FormItem>
              <FormLabel className="flex items-center">
                <Trophy className="h-4 w-4 mr-2" />
                Sports
              </FormLabel>
              <div className="space-y-2">
                {sportsFields.map((field: any, index: number) => (
                  <div key={field.id} className="flex gap-x-2">
                    <FormField
                      control={form.control}
                      name={`sports.${index}`}
                      render={({ field }) => (
                        <FormItem className="flex-1">
                          <FormControl>
                            <Select
                              value={field.value || ""}
                              onValueChange={field.onChange}
                              disabled={isPending || sportsLoading}
                            >
                              <SelectTrigger data-testid={`select-sport-${index}`}>
                                <SelectValue placeholder={sportsLoading ? "Loading sports..." : "Select sport"} />
                              </SelectTrigger>
                              <SelectContent>
                                {sports.map((sport) => (
                                  <SelectItem key={sport.code} value={sport.code}>{sport.name}</SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      onClick={() => removeSport(index)}
                      disabled={isPending}
                      data-testid={`button-remove-sport-${index}`}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                ))}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => appendSport("")}
                  disabled={isPending || sportsLoading}
                  data-testid="button-add-sport"
                >
                  <Plus className="h-4 w-4 mr-2" />
                  Add Sport
                </Button>
              </div>
            </FormItem>

            {/* Dynamic Positions for Selected Sports */}
            {selectedSportCodes.length > 0 && Object.keys(positionsByCode).some(code => positionsByCode[code]?.length > 0) && (
              <FormItem>
                <FormLabel className="flex items-center">
                  <Trophy className="h-4 w-4 mr-2" />
                  Positions
                  {positionsLoading && <span className="ml-2 text-xs text-muted-foreground">(Loading...)</span>}
                </FormLabel>
                <div className="space-y-4">
                  {selectedSportCodes.map((sportCode) => {
                    const sportPositions = positionsByCode[sportCode] || [];
                    if (sportPositions.length === 0) return null;

                    // Get sport name from the sports list
                    const sport = sports.find(s => s.code === sportCode);
                    const sportName = sport?.name || sportCode;

                    return (
                      <div key={sportCode} className="space-y-2">
                        <div className="text-sm font-medium text-muted-foreground">
                          {sportName}
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                          {sportPositions.map((position) => (
                            <FormField
                              key={position.id}
                              control={form.control}
                              name="positions"
                              render={({ field }) => {
                                return (
                                  <FormItem className="flex flex-row items-start gap-x-3 gap-y-0">
                                    <FormControl>
                                      <Checkbox
                                        checked={field.value?.includes(position.code) || false}
                                        onCheckedChange={(checked) => {
                                          const currentPositions = field.value || [];
                                          if (checked) {
                                            field.onChange([...currentPositions, position.code]);
                                          } else {
                                            field.onChange(
                                              currentPositions.filter((pos: string) => pos !== position.code)
                                            );
                                          }
                                        }}
                                        disabled={isPending}
                                        data-testid={`checkbox-position-${position.code}`}
                                      />
                                    </FormControl>
                                    <FormLabel className="text-sm font-normal">
                                      {position.shortName || position.code} - {position.name}
                                    </FormLabel>
                                  </FormItem>
                                )
                              }}
                            />
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
                <FormMessage />
              </FormItem>
            )}

            {/* Email Addresses */}
            <FormItem>
              <FormLabel className="flex items-center">
                <Mail className="h-4 w-4 mr-2" />
                Email Addresses <span className="text-red-500">*</span>
              </FormLabel>
              <div className="space-y-2">
                {emailFields.map((field: any, index: number) => (
                  <div key={field.id} className="flex gap-x-2">
                    <FormField
                      control={form.control}
                      name={`emails.${index}`}
                      render={({ field }) => (
                        <FormItem className="flex-1">
                          <FormControl>
                            <Input 
                              {...field}
                              type="email"
                              placeholder="Enter email address"
                              disabled={isPending}
                              data-testid={`input-email-${index}`}
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      onClick={() => removeEmail(index)}
                      disabled={isPending}
                      data-testid={`button-remove-email-${index}`}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                ))}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => appendEmail("")}
                  disabled={isPending}
                  data-testid="button-add-email"
                >
                  <Plus className="h-4 w-4 mr-2" />
                  Add Email
                </Button>
              </div>
            </FormItem>

            {/* Phone Numbers */}
            <FormItem>
              <FormLabel className="flex items-center">
                <Phone className="h-4 w-4 mr-2" />
                Phone Numbers
              </FormLabel>
              <div className="space-y-2">
                {phoneFields.map((field: any, index: number) => (
                  <div key={field.id} className="flex gap-x-2">
                    <FormField
                      control={form.control}
                      name={`phoneNumbers.${index}`}
                      render={({ field }) => (
                        <FormItem className="flex-1">
                          <FormControl>
                            <Input
                              {...field}
                              type="tel"
                              placeholder="Enter phone number"
                              disabled={isPending}
                              data-testid={`input-phone-${index}`}
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      onClick={() => removePhone(index)}
                      disabled={isPending}
                      data-testid={`button-remove-phone-${index}`}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                ))}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => appendPhone("")}
                  disabled={isPending}
                  data-testid="button-add-phone"
                >
                  <Plus className="h-4 w-4 mr-2" />
                  Add Phone
                </Button>
              </div>
            </FormItem>

            {/* Parent/Guardian Email */}
            <FormField
              control={form.control}
              name="parentEmail"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Parent/Guardian Email</FormLabel>
                  <FormDescription>
                    Optional. If provided, the parent will be notified and can create an account to monitor this athlete.
                  </FormDescription>
                  <FormControl>
                    <Input
                      type="email"
                      placeholder="parent@example.com"
                      {...field}
                      value={field.value ?? ''}
                      onChange={(e) => field.onChange(e.target.value || null)}
                      disabled={isPending}
                      data-testid="input-athlete-parentemail"
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            {/* Team Assignment */}
            {!isEditing && (
              <FormItem>
                <FormLabel className="flex items-center">
                  <Users className="h-4 w-4 mr-2" />
                  {labels.team} Assignment
                </FormLabel>
                <div className="space-y-3">
                  {/* Existing Teams */}
                  <div className="space-y-2">
                    {teams.filter((t: Team) => !t.isArchived).map((team: Team) => (
                      <div key={team.id} className="flex items-center gap-x-2">
                        <Checkbox
                          checked={selectedTeamIds.includes(team.id)}
                          onCheckedChange={(checked) => {
                            if (checked) {
                              setSelectedTeamIds([...selectedTeamIds, team.id]);
                            } else {
                              setSelectedTeamIds(selectedTeamIds.filter(id => id !== team.id));
                            }
                          }}
                          disabled={isPending}
                          data-testid={`checkbox-team-${team.id}`}
                        />
                        <label className="text-sm font-normal cursor-pointer">
                          {team.name} ({team.level})
                        </label>
                      </div>
                    ))}
                    {teams.filter((t: Team) => !t.isArchived).length === 0 && !showCreateTeam && (
                      <p className="text-sm text-gray-500">No {labels.teams.toLowerCase()} available</p>
                    )}
                  </div>

                  {/* Create New Team Option */}
                  {!showCreateTeam ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setShowCreateTeam(true)}
                      disabled={isPending}
                      data-testid="button-show-create-team"
                    >
                      <Plus className="h-4 w-4 mr-2" />
                      Create New {labels.team}
                    </Button>
                  ) : (
                    <div className="space-y-2 p-3 border rounded-lg bg-gray-50">
                      <div className="flex items-center justify-between">
                        <label className="text-sm font-medium">New {labels.team}</label>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setShowCreateTeam(false);
                            setNewTeamName("");
                          }}
                          disabled={isPending || createTeamMutation.isPending}
                        >
                          <X className="h-4 w-4" />
                        </Button>
                      </div>
                      <Input
                        placeholder={`${labels.team} name`}
                        value={newTeamName}
                        onChange={(e) => setNewTeamName(e.target.value)}
                        disabled={isPending || createTeamMutation.isPending}
                        data-testid="input-new-team-name"
                      />
                      <Select
                        value={newTeamLevel}
                        onValueChange={(value: "Club" | "HS" | "College") => setNewTeamLevel(value)}
                        disabled={isPending || createTeamMutation.isPending}
                      >
                        <SelectTrigger data-testid="select-new-team-level">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="Club">Club</SelectItem>
                          <SelectItem value="HS">High School</SelectItem>
                          <SelectItem value="College">College</SelectItem>
                        </SelectContent>
                      </Select>
                      {createTeamMutation.isPending && (
                        <p className="text-sm text-gray-500">Creating {labels.team.toLowerCase()}...</p>
                      )}
                    </div>
                  )}
                </div>
              </FormItem>
            )}
            </div>
            </div>
          </ScrollArea>

          <div className="px-6 py-4 border-t bg-white shrink-0">
            <div className="flex justify-end gap-x-3">
              <Button 
                type="button" 
                variant="outline" 
                onClick={onClose}
                disabled={isPending}
                data-testid="button-cancel-athlete"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={isPending}
                data-testid="submit-athlete"
              >
                {isPending ? "Saving..." : isEditing ? "Update Athlete" : "Add Athlete"}
              </Button>
            </div>
          </div>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}