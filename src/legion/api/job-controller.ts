/**
 * Job controller: background job roster, schedules, and human cancellation.
 *
 * @module legion/api/job-controller
 */

import type { JobService } from "../jobs/service.js";
import { ApiError } from "./errors.js";
import type { ApiContribution, ApiRoute } from "./types.js";

export interface JobControllerOptions {
  jobs: JobService;
}

export class JobController {
  private readonly jobs: JobService;

  constructor(options: JobControllerOptions) {
    this.jobs = options.jobs;
  }

  contribution(): ApiContribution {
    return { routes: this.routes() };
  }

  routes(): ApiRoute[] {
    return [
      {
        method: "GET",
        path: "/api/jobs",
        access: { action: "job/list" },
        handler: () => ({ jobs: this.jobs.list() }),
      },
      {
        method: "GET",
        path: "/api/jobs/schedules",
        access: { action: "job/list" },
        handler: () => ({ schedules: this.jobs.listSchedules() }),
      },
      {
        method: "DELETE",
        path: "/api/jobs/schedules/:scheduleId",
        access: { action: "job/control" },
        handler: (context) => ({
          cancelled: this.jobs.cancelSchedule(context.params.scheduleId),
          scheduleId: context.params.scheduleId,
        }),
      },
      {
        method: "GET",
        path: "/api/jobs/:jobId",
        access: { action: "job/read" },
        handler: (context) => {
          const job = this.jobs.get(context.params.jobId);
          if (job === undefined) {
            throw new ApiError("JOB_NOT_FOUND", `Job "${context.params.jobId}" was not found.`, 404);
          }
          return job;
        },
      },
      {
        method: "POST",
        path: "/api/jobs/:jobId/cancel",
        access: { action: "job/control" },
        handler: (context) => {
          const job = this.jobs.get(context.params.jobId);
          if (job === undefined) {
            throw new ApiError("JOB_NOT_FOUND", `Job "${context.params.jobId}" was not found.`, 404);
          }
          return {
            cancelled: this.jobs.cancel(context.params.jobId),
            outcome: job.status === "completed" || job.status === "failed" || job.status === "cancelled"
              ? "already-finished"
              : "requested",
          };
        },
      },
    ];
  }
}
