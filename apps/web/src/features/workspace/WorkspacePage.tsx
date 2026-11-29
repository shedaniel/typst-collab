import { useParams } from "react-router-dom";
import { ApiError, api } from "~/lib/api";
import { useAsync } from "~/lib/useAsync";
import { BootScreen } from "~/app/BootScreen";
import { Workspace } from "./Workspace";
import { loadAccess } from "~/features/auth/access";
import { authApi } from "~/features/auth/authApi";
import { GuestEnded, ProjectUnavailable } from "~/features/auth/AccessScreens";
import { useAuth } from "~/lib/auth";

export default function WorkspacePage() {
  const { projectId = "" } = useParams();
  // rights first (accounts mode), then the project: both must be here before the workspace opens
  const project = useAsync(async () => { const a = await loadAccess(projectId, authApi.access); void a; return api.project(projectId); }, [projectId]);

  const ended = useAuth((s) => s.ended);
  if (ended) return <GuestEnded reason={ended} />;
  if (project.error instanceof ApiError && (project.error.status === 404 || project.error.status === 403)) return <ProjectUnavailable />;
  if (project.error && (!project.data || project.data.id !== projectId)) {
    return (
      <div className="crash" role="alert">
        <h2 className="crash__title">Can’t open this project</h2>
        <p className="crash__msg">{project.error.message}</p>
        <div className="crash__actions"><button type="button" className="btn btn--primary" onClick={project.reload}>Try again</button><a className="btn" href="/">All projects</a></div>
      </div>
    );
  }
  if (!project.data || project.data.id !== projectId) return <BootScreen />;
  return <Workspace key={project.data.id} project={project.data} />;
}
