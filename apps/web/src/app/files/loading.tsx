import { LoadingPage } from '@/components/Loading';
import s from './files.module.css';

// While a place in Files and folders loads: the way back to the top stays where the page puts it; the name of the
// place, the tree, the list and the details are grey blocks until they arrive.
export default function FilesLoading() {
  return (
    <LoadingPage what="files and folders">
      <p className={s.crumbs}>
        <a href="/files">Files and folders</a>
      </p>
      <div aria-hidden="true">
        <span className="skeleton skeleton-title" />
        <span className="skeleton skeleton-line short" />
        <div className={s.layout}>
          <div className={s.tree}>
            <span className="skeleton skeleton-row" />
            <span className="skeleton skeleton-row" />
            <span className="skeleton skeleton-row" />
          </div>
          <div className={s.list}>
            <span className="skeleton skeleton-row" />
            <span className="skeleton skeleton-row" />
            <span className="skeleton skeleton-row" />
            <span className="skeleton skeleton-row" />
          </div>
        </div>
      </div>
    </LoadingPage>
  );
}
