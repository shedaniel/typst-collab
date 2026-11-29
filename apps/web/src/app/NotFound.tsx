import { Link } from "react-router-dom";
import { Wordmark } from "./Logo";

export function NotFound({ what = "page" }: { what?: string }) {
  return (
    <main className="notfound">
      <Link to="/" className="notfound__brand" aria-label="Typst Collab home"><Wordmark /></Link>
      <div className="notfound__body">
        <div className="notfound__code" aria-hidden="true">404</div>
        <h1 className="notfound__title">This {what} isn’t in the manuscript.</h1>
        <p className="notfound__text">The link may be mistyped, or the project was deleted by someone else.</p>
        <Link to="/" className="btn btn--primary">Back to projects</Link>
      </div>
    </main>
  );
}
