/**
 * Programs: weekly times and enrollments (AM-FEAT-038)
 *
 * SECURITY MODEL: as in training-session-routes.ts: a coach or org admin of the ROW's organization or a site admin, with
 * Sessions on; everyone else gets 404. The answers name athletes: never reuse them for a family or the public page.
 */

import type { Express } from "express";
import { enrollmentCreateSchema, enrollmentPreviewSchema, programCreateSchema, programUpdateSchema } from "@shared/training-programs";
import {
  createProgram, deleteProgram, enrollAthlete, getProgram, listPrograms, previewEnrollment, programOrganizationId, retireProgram, updateProgram,
} from "../services/training-program-service";
import { coachOf, handle, ofOrganization } from "./training-session-routes";

const ofProgram = coachOf(programOrganizationId);

export function registerTrainingProgramRoutes(app: Express) {
  app.get("/api/organizations/:id/programs", ofOrganization, handle("loading programs", async (req, res) => {
    res.json(await listPrograms(req.params.id));
  }));
  app.post("/api/organizations/:id/programs", ofOrganization, handle("creating the program", async (req, res) => {
    res.status(201).json(await createProgram(req.params.id, req.session.user!.id, programCreateSchema.parse(req.body)));
  }));
  app.get("/api/programs/:id", ofProgram, handle("loading the program", async (req, res) => {
    res.set("Cache-Control", "private, no-store").json(await getProgram(req.params.id));
  }));
  app.put("/api/programs/:id", ofProgram, handle("saving the program", async (req, res) => {
    res.json(await updateProgram(req.params.id, req.session.user!.id, programUpdateSchema.parse(req.body)));
  }));
  app.post("/api/programs/:id/retire", ofProgram, handle("retiring the program", async (req, res) => {
    res.json(await retireProgram(req.params.id, req.session.user!.id));
  }));
  app.delete("/api/programs/:id", ofProgram, handle("deleting the program", async (req, res) => {
    await deleteProgram(req.params.id, req.session.user!.id);
    res.json({ id: req.params.id });
  }));

  // Writes nothing: the dates and warnings the coach confirms with POST .../enrollments
  app.post("/api/programs/:id/enrollments/preview", ofProgram, handle("checking the dates", async (req, res) => {
    res.json(await previewEnrollment(req.params.id, enrollmentPreviewSchema.parse(req.body)));
  }));
  app.post("/api/programs/:id/enrollments", ofProgram, handle("enrolling the athlete", async (req, res) => {
    res.status(201).json({ id: await enrollAthlete(req.params.id, req.session.user!.id, enrollmentCreateSchema.parse(req.body)) });
  }));
}
