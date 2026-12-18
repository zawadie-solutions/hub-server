"use strict";
// Starting sizes, used when a guideline gives none. Editable on the Rules screen.
const AREAS = ["Logo", "Clear space", "Colour", "Typography", "Voice", "Trademarks", "AI content", "Legibility", "Safe zones", "Other"];
const DEFAULT_FORMATS = [
  { name: "Instagram or Facebook feed", sizes: [[1080, 1350], [1080, 1080]], safeTop: 0, safeBottom: 0 },
  { name: "Story, Reel cover or TikTok", sizes: [[1080, 1920]], safeTop: 14, safeBottom: 20 },
  { name: "Facebook link image", sizes: [[1200, 630]], safeTop: 0, safeBottom: 0 },
];
module.exports = { AREAS, DEFAULT_FORMATS };
