import { writePostbackMarker } from './beskeder-navigation';

/**
 * Submit an ASP.NET WebForms postback from the extension's isolated world.
 *
 * `window.__doPostBack` lives in the page's MAIN world and is invisible to
 * content scripts, so calling it from here silently does nothing. Instead we
 * set the hidden __EVENTTARGET/__EVENTARGUMENT fields and submit the form,
 * which is exactly what __doPostBack does (minus inline-script injection,
 * which MV3 CSP blocks).
 *
 * Returns false when the form is missing or submission threw, so callers can
 * reset their pending UI.
 */
export function submitPostBack(eventTarget: string, eventArgument = ''): boolean {
  try {
    const form = document.getElementById('aspnetForm') as HTMLFormElement | null;
    if (!form) return false;
    const ensureHidden = (name: string) => {
      let input = form.querySelector<HTMLInputElement>(`input[name="${name}"]`);
      if (!input) {
        input = document.createElement('input');
        input.type = 'hidden';
        input.name = name;
        input.id = name;
        form.appendChild(input);
      }
      return input;
    };
    ensureHidden('__EVENTTARGET').value = eventTarget;
    ensureHidden('__EVENTARGUMENT').value = eventArgument;
    // The answer lands on the form's action URL, which may have no query:
    // the "Nyeste" auto-redirect must not discard it (lib/beskeder-navigation.ts).
    writePostbackMarker();
    form.submit();
    return true;
  } catch (err) {
    console.warn('[BetterLectio] Postback failed:', eventTarget, err);
    return false;
  }
}
