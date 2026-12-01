import { LoadingPage } from '@/components/Loading';

// While a search runs: the heading, then the search box and its button at the size and place the page gives them.
export default function SearchLoading() {
  return (
    <LoadingPage what="search results">
      <h1>Search</h1>
      <div aria-hidden="true">
        <div className="search-form">
          <span className="skeleton skeleton-control grow" />
          <span className="skeleton skeleton-control button-size" />
        </div>
        <span className="skeleton skeleton-line" />
        <span className="skeleton skeleton-row" />
        <span className="skeleton skeleton-row" />
        <span className="skeleton skeleton-row" />
      </div>
    </LoadingPage>
  );
}
