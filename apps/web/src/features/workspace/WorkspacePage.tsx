import { useParams } from "react-router-dom";
import { ApiError, api } from "~/lib/api";
import { useAsync } from "~/lib/useAsync";
import { BootScreen } from "~/app/BootScreen";
import { NotFound } from "~/app/NotFound";
import { Workspace } from "./Workspace";

export default function WorkspacePage() {
  const { projectId = "" } = useParams();
  const project = useAsync(() => api.project(projectId), [projectId]);

  if (project.error instanceof ApiError && project.error.status === 404) return <NotFound what="project" />;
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
