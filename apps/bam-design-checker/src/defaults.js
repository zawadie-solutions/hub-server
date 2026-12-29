"use strict";
// Starting sizes, used when a guideline gives none. Editable on the Rules screen.
const AREAS = ["Logo", "Clear space", "Colour", "Typography", "Voice", "Trademarks", "AI content", "Legibility", "Safe zones", "Other"];
const DEFAULT_FORMATS = [
  { name: "Instagram or Facebook feed", sizes: [[1080, 1350], [1080, 1080]], safeTop: 0, safeBottom: 0 },
  { name: "Story, Reel cover or TikTok", sizes: [[1080, 1920]], safeTop: 14, safeBottom: 20 },
  { name: "Facebook link image", sizes: [[1200, 630]], safeTop: 0, safeBottom: 0 },
];
// Added to every AI draft: a guideline says how to use the logo, not that a post must carry one, so without this a
// design with no logo passes. The manager can still edit or remove it in the draft.
const LOGO_RULE = { area: "Logo", text: "The image includes an official brand logo. A design with no logo fails this rule.", required: true };
module.exports = { AREAS, DEFAULT_FORMATS, LOGO_RULE };
