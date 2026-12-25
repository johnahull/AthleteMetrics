/**
 * Programs: weekly times and enrollments (AM-FEAT-038)
 *
 * SECURITY MODEL: as in training-session-routes.ts: a coach or org admin of the ROW's organization or a site admin, with
 * Sessions on; everyone else gets 404. The answers name athletes: never reuse them for a family or the public page.
 */

import type { Express } from "express";
import {
  enrollmentCreateSchema, enrollmentPreviewSchema, enrollmentRemoveSchema, makeupSchema, programCreateSchema, programUpdateSchema, timesChangeSchema, timesPreviewSchema,
  weeklyTimeChangeSchema,
} from "@shared/training-programs";
import { addMakeup, changeTimes, changeWeeklyTime, previewTimes, removeFromProgram } from "../services/program-changes-service";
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

  app.post("/api/programs/:id/enrollments/:enrollmentId/remove", ofProgram, handle("removing the athlete", async (req, res) => {
    await removeFromProgram(req.params.id, req.params.enrollmentId, req.session.user!.id, enrollmentRemoveSchema.parse(req.body).fromDate);
    res.json({ id: req.params.enrollmentId });
  }));
  app.post("/api/programs/:id/enrollments/:enrollmentId/weekly-times/preview", ofProgram, handle("checking the dates", async (req, res) => {
    res.json(await previewTimes(req.params.id, req.params.enrollmentId, timesPreviewSchema.parse(req.body)));
  }));
  app.post("/api/programs/:id/enrollments/:enrollmentId/weekly-times", ofProgram, handle("changing the weekly times", async (req, res) => {
    await changeTimes(req.params.id, req.params.enrollmentId, req.session.user!.id, timesChangeSchema.parse(req.body));
    res.json({ id: req.params.enrollmentId });
  }));
  // These two save only with the planId of an earlier answer; without one the answer says what would happen
  app.post("/api/programs/:id/make-ups", ofProgram, handle("adding the make-up date", async (req, res) => {
    res.json(await addMakeup(req.params.id, req.session.user!.id, makeupSchema.parse(req.body)));
  }));
  app.post("/api/programs/:id/weekly-times/:weeklyTimeId", ofProgram, handle("changing the weekly time", async (req, res) => {
    res.json(await changeWeeklyTime(req.params.id, req.params.weeklyTimeId, req.session.user!.id, weeklyTimeChangeSchema.parse(req.body)));
  }));
}
