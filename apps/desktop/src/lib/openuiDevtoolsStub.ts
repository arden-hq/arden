// Stands in for `@openuidev/devtools` (vite.config.ts alias). In development
// react-lang imports that inspector and mounts it on the page; Arden never
// loads it. The import fails here, and react-lang swallows the failure.
throw new Error("OpenUI devtools are not part of Arden");
