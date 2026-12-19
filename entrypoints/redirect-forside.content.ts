import { forsideRedirectUrl } from "@/lib/forside-redirect";

// Matches stay as they were (a new match would be a permission change); the
// decision to redirect is made in code: only the bare default.aspx goes to
// the forside, so Lectio's Hovedmenu, Kontakt and Hjælp stay reachable.
export default defineContentScript({
  matches: ["*://www.lectio.dk/lectio/*/default.aspx*"],
  runAt: "document_start",
  main() {
    const newUrl = forsideRedirectUrl(window.location.href);
    if (!newUrl) return;
    window.location.replace(newUrl);
  },
});
