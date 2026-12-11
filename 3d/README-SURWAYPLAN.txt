This folder is a build of the SuperSplat Editor by PlayCanvas (https://github.com/playcanvas/supersplat),
version 3.10.2, used under the MIT licence in SUPERSPLAT-LICENSE.txt.

One change was made to the built index.js for SurwayPlan: models handed over in memory
(blob: URLs) are loaded without trying to resolve a folder for them. Search for "SurwayPlan:"
in index.js to see it. Source maps were left out to keep the folder small.
