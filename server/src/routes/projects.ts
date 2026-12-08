import { Router } from "express";
import type {
  CreateCampaignInput,
  CreateProjectGoalInput,
  CreateProjectInput,
  ProposedCampaign,
  UpdateCampaignInput,
  UpdateProjectGoalInput,
  UpdateProjectInput,
  UpsertContentMetricInput,
} from "@studio/shared";
import type { ProjectService } from "../services/projectService.js";

export function createProjectsRouter(projectService: ProjectService): Router {
  const router = Router();

  // --- Projects ---
  router.get("/", (req, res) => {
    const includeArchived = req.query.includeArchived === "1";
    res.json(projectService.listProjects(includeArchived));
  });

  router.post("/", (req, res) => {
    const body = (req.body && typeof req.body === "object" ? req.body : {}) as CreateProjectInput;
    const created = projectService.createProject(body);
    res.status(201).json(created);
  });

  router.get("/:id", (req, res) => {
    const project = projectService.getProject(String(req.params.id));
    if (!project) {
      res.status(404).json({ error: "Проект не найден" });
      return;
    }
    res.json(project);
  });

  router.patch("/:id", (req, res) => {
    const id = String(req.params.id);
    const body = (req.body && typeof req.body === "object" ? req.body : {}) as UpdateProjectInput;
    const updated = projectService.updateProject(id, body);
    res.json(updated);
  });

  router.delete("/:id", (req, res) => {
    const id = String(req.params.id);
    projectService.deleteProject(id);
    res.json({ ok: true });
  });

  // --- Strategy Summary ---
  router.get("/:id/strategy-summary", (req, res) => {
    const id = String(req.params.id);
    res.json(projectService.getStrategySummary(id));
  });

  // --- Goals ---
  router.get("/:id/goals", (req, res) => {
    res.json(projectService.listGoals(String(req.params.id)));
  });

  router.post("/:id/goals", (req, res) => {
    const body = (req.body && typeof req.body === "object" ? req.body : {}) as CreateProjectGoalInput;
    const created = projectService.createGoal(String(req.params.id), body);
    res.status(201).json(created);
  });

  router.patch("/:id/goals/:goalId", (req, res) => {
    const body = (req.body && typeof req.body === "object" ? req.body : {}) as UpdateProjectGoalInput;
    const updated = projectService.updateGoal(String(req.params.id), String(req.params.goalId), body);
    res.json(updated);
  });

  router.delete("/:id/goals/:goalId", (req, res) => {
    projectService.deleteGoal(String(req.params.id), String(req.params.goalId));
    res.json({ ok: true });
  });

  // --- Campaigns / Chains ---
  router.get("/:id/campaigns", (req, res) => {
    res.json(projectService.listCampaigns(String(req.params.id)));
  });

  router.post("/:id/campaigns", (req, res) => {
    const body = (req.body && typeof req.body === "object" ? req.body : {}) as CreateCampaignInput;
    const created = projectService.createCampaign(String(req.params.id), body);
    res.status(201).json(created);
  });

  router.post("/:id/campaigns/apply-proposal", (req, res) => {
    const body = (req.body && typeof req.body === "object" ? req.body : {}) as ProposedCampaign;
    const result = projectService.applyProposedCampaign(String(req.params.id), body);
    res.status(201).json(result);
  });

  router.patch("/:id/campaigns/:campaignId", (req, res) => {
    const body = (req.body && typeof req.body === "object" ? req.body : {}) as UpdateCampaignInput;
    const updated = projectService.updateCampaign(
      String(req.params.id),
      String(req.params.campaignId),
      body,
    );
    res.json(updated);
  });

  router.delete("/:id/campaigns/:campaignId", (req, res) => {
    projectService.deleteCampaign(String(req.params.id), String(req.params.campaignId));
    res.json({ ok: true });
  });

  // --- Metrics ---
  router.get("/:id/metrics", (req, res) => {
    res.json(projectService.listMetrics(String(req.params.id)));
  });

  router.put("/:id/metrics/:itemId", (req, res) => {
    const body = (req.body && typeof req.body === "object" ? req.body : {}) as UpsertContentMetricInput;
    const saved = projectService.upsertMetric(
      String(req.params.id),
      String(req.params.itemId),
      body,
    );
    res.json(saved);
  });

  // --- AI Strategist ---
  router.post("/:id/strategy/propose-chain", async (req, res) => {
    const body = (req.body && typeof req.body === "object" ? req.body : {}) as {
      brief?: string;
      goalId?: string | null;
      stepsCount?: number;
    };
    const result = await projectService.proposeCampaignWithAi(
      String(req.params.id),
      typeof body.brief === "string" ? body.brief : "",
      {
        goalId: body.goalId ?? null,
        stepsCount: typeof body.stepsCount === "number" ? body.stepsCount : undefined,
      },
    );
    res.json(result);
  });

  router.post("/:id/strategy/review-metrics", async (req, res) => {
    const result = await projectService.reviewMetricsWithAi(String(req.params.id));
    res.json(result);
  });

  return router;
}
