// The Reader's paging, shared by the API and the web app (`@poii/contracts/reader`). Pure code without zod, apart from the
// contract itself, so the browser's bundles stay as light as they were.
export * from './pages.js';
export * from './markdown.js';
export * from './file-pages.js';
export * from './passage.js';
