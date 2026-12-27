import { APIError, type APIClient } from "./api.js";
import { getActiveOrganizationId, getActiveProjectId } from "./config.js";
import {
  invalidInput,
  notInitialized,
  notInOrganization,
  organizationNotFound,
  projectNotFound,
} from "./errors.js";
import {
  linkProblem,
  readProjectConfig,
  readProjectConfigV2,
  resolveProject,
} from "./project-config.js";
import { severalOrganizations } from "./ui.js";

/** Falling back past a damaged link would read some other project's secrets. */
function refuseDamagedLink(): void {
  if (linkProblem()) throw notInitialized();
}

export async function pickOrganizationId(
  api: APIClient,
  requested?: string
): Promise<string | null> {
  if (!requested) refuseDamagedLink();
  const known =
    readProjectConfig()?.organizationId ?? getActiveOrganizationId();
  if (!requested && known) return known;

  const organizations = await api.listOrganizations();
  if (requested) {
    const match = organizations.find(
      ({ _id, slug }) => _id === requested || slug === requested
    );
    if (!match) throw organizationNotFound(organizations, requested);
    return match._id;
  }
  if (organizations.length === 0) return null;
  if (organizations.length > 1) throw severalOrganizations(organizations);
  return organizations[0]._id;
}

export async function pickProjectId(
  api: APIClient,
  requested?: string,
  organization?: string
): Promise<string> {
  const config = readProjectConfigV2();
  if (!requested) {
    refuseDamagedLink();
    const linked = config && resolveProject(config);
    const projectId = linked?.projectId ?? getActiveProjectId();
    if (!projectId) {
      throw invalidInput(
        "No project specified. Use --project or run `envpilot init` first."
      );
    }
    if (organization) {
      const [wanted, project] = await Promise.all([
        pickOrganizationId(api, organization),
        api.getProject(projectId).catch((error: unknown) => {
          if (error instanceof APIError && error.statusCode === 404)
            return null;
          throw error;
        }),
      ]);
      // Someone who only has variables shared with them cannot see the project,
      // so for them the link has to say where it belongs.
      const actual = project?.organizationId ?? linked?.organizationId;
      if (actual !== wanted) {
        throw invalidInput(
          `Your current project is not in ${organization}. Name one that is with --project.`
        );
      }
    }
    return projectId;
  }

  const named = organization
    ? await pickOrganizationId(api, organization)
    : undefined;
  const linked = config?.projects.find(
    ({ projectId, projectName, organizationId }) =>
      (!named || organizationId === named) &&
      (projectId === requested ||
        projectName.toLowerCase() === requested.toLowerCase())
  );
  if (linked) return linked.projectId;

  if (!named) {
    // An id is enough by itself. Anything else makes this lookup fail.
    const project = await api.getProject(requested).catch(() => null);
    if (project) return project._id;
  }
  const organizationId = named ?? (await pickOrganizationId(api));
  if (!organizationId) throw notInOrganization();
  const projects = await api.listProjects(organizationId);
  const match = projects.find(
    ({ _id, slug, name }) =>
      _id === requested ||
      slug === requested ||
      name.toLowerCase() === requested.toLowerCase()
  );
  if (!match) throw projectNotFound(projects, requested);
  return match._id;
}
