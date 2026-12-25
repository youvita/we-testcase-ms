// Every service that defines a job kind, so each kind has its builder before
// any job is taken back. A new kind's service belongs here too.
import "./ai-case-update.service";
import "./ai-coverage.service";
import "./ai-explore.service";
import "./ai-ia-links.service";
import "./ai-ia.service";
import "./ai-impact.service";
import "./ai-key-cases.service";
import "./ai-requirements.service";
import "./ai-scripts.service";

export { resumeJobs } from "./ai-job.service";
