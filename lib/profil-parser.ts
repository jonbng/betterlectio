import { QR_DECODE_MESSAGE_TYPE, bytesToBase64, type QrDecodeMessage, type QrDecodeResponse } from '@/lib/qr-decode';
import { isSessionExpired } from '@/lib/iframe-post';
import { lectioFetch, lectioImageSrc } from '@/lib/lectio-fetch';
import { headerMatches } from './header-match';

// ── Types ──────────────────────────────────────────────────────────────

export interface ProfilData {
  firstName: string;
  lastName: string;
  fullName: string;
  classCode: string;
  pictureUrl: string;
  schoolName: string;
  address: string;
  postalCode: string;
  coName: string;
  placeName: string;
  phone: string;
  email: string;
  altContact: string;
}

export interface StudiekortData {
  name: string;
  school: string;
  birthday: string;
  photoUrl: string;
  qrUrl: string;
  timestamp: string;
}

export interface SessionEntry {
  lastLogin: string;
  created: string;
  expiry: string;
  device: string;
  isCurrent: boolean;
  deleteIndex: number;
}

// ── Profil parser (studentIndstillinger.aspx) ──────────────────────────

export function parseProfilFromDOM(doc: Document = document): ProfilData {
  // Picture URL from header
  const picEl = doc.getElementById('s_m_HeaderContent_picctrlthumbimage') as HTMLImageElement | null;
  const pictureUrl = picEl?.src || '';

  // Name + class from title: "Eleven Jonathan Arthur Hojer Bangert(k), 1x - Profil"
  const titleEl = doc.getElementById('s_m_HeaderContent_MainTitle');
  const titleSpan = titleEl?.querySelector('.ls-hidden-smallscreen');
  const titleText = titleSpan?.textContent?.trim() || '';
  // Extract: "Eleven {name}({status}), {class} - "
  const titleMatch = titleText.match(/^Eleven\s+(.+?)(?:\([^)]*\))?,\s*(\S+)\s*-\s*$/);
  const fullName = titleMatch?.[1]?.trim() || '';
  const classCode = titleMatch?.[2] || '';

  // School name from header
  const schoolNameEl = doc.querySelector('.ls-master-header-institution-name');
  const schoolName = schoolNameEl?.textContent?.trim() || '';

  // Parse the "Mine oplysninger" table
  const rows = doc.querySelectorAll('.ls-std-table-inputlist tr');
  let firstName = '';
  let lastName = '';
  let coName = '';
  let address = '';
  let placeName = '';
  let postalCode = '';

  for (const row of rows) {
    const th = row.querySelector('th');
    const td = row.querySelector('td');
    if (!th || !td) continue;
    const label = th.textContent;
    const value = td.textContent?.trim() || '';

    // Exact labels ("Fornavn:", "C/O navn:", "Post nr.:"), never prefixes.
    if (headerMatches(label, 'fornavn')) firstName = value;
    else if (headerMatches(label, 'efternavn')) lastName = value;
    else if (headerMatches(label, ['c/o navn', 'c/o'])) coName = value;
    else if (headerMatches(label, 'gadenavn')) address = value;
    else if (headerMatches(label, 'stednavn')) placeName = value;
    else if (headerMatches(label, ['post nr.', 'post nr', 'postnr.', 'postnr'])) postalCode = value;
  }

  // Editable fields - read from inputs
  const phoneInput = doc.getElementById('s_m_Content_Content_phoneno3txt_tb') as HTMLInputElement | null;
  const emailInput = doc.getElementById('s_m_Content_Content_emailtxt_tb') as HTMLInputElement | null;
  const altContactInput = doc.getElementById('s_m_Content_Content_alternativKontakt_tb') as HTMLInputElement | null;

  return {
    firstName,
    lastName,
    fullName: fullName || `${firstName} ${lastName}`.trim(),
    classCode,
    pictureUrl,
    schoolName,
    address,
    postalCode,
    coName,
    placeName,
    phone: phoneInput?.value || '',
    email: emailInput?.value || '',
    altContact: altContactInput?.value || '',
  };
}

// ── Studiekort parser (digitaltStudiekort.aspx) ────────────────────────

export function parseStudiekortFromDoc(doc: Document): StudiekortData {
  const nameEl = doc.getElementById('s_m_Content_Content_StudentName');
  const schoolEl = doc.getElementById('s_m_Content_Content_SchoolName');
  const birthdayEl = doc.getElementById('s_m_Content_Content_StudentBirthday');
  const photoEl = doc.getElementById('s_m_Content_Content_StudPic') as HTMLImageElement | null;

  // QR URL is in a script: LectioQRCode.Initialize('...', 'URL', ...)
  let qrUrl = '';
  const scripts = doc.querySelectorAll('script');
  for (const script of scripts) {
    const text = script.textContent || '';
    const qrMatch = text.match(/LectioQRCode\.Initialize\([^,]+,\s*'([^']+)'/);
    if (qrMatch) {
      qrUrl = qrMatch[1];
      break;
    }
  }

  // Timestamp: "© Lectio d. 18/3-2026 09:27"
  const timestampEl = doc.getElementById('s_m_Content_Content_LectioCR');
  const timestamp = timestampEl?.textContent?.trim() || '';

  return {
    name: nameEl?.textContent?.trim() || '',
    school: schoolEl?.textContent?.trim() || '',
    birthday: birthdayEl?.textContent?.trim() || '',
    photoUrl: photoEl?.src || '',
    qrUrl,
    timestamp,
  };
}

export async function fetchStudiekortData(schoolId: string): Promise<StudiekortData> {
  const url = `${window.location.origin}/lectio/${schoolId}/digitaltStudiekort.aspx`;
  const resp = await lectioFetch(url, { credentials: 'include', lane: 'user' });
  const html = await resp.text();
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');
  return parseStudiekortFromDoc(doc);
}

// ── QR code (studentIndstillinger.aspx postback) ──────────────────

/** Fetch the QR URL by triggering the "Vis QR kode" postback. */
/** Thrown by fetchQrUrl when the user's own Lectio session is logged out. */
export class LectioLoggedOutError extends Error {
  constructor() {
    super('Lectio session is logged out');
    this.name = 'LectioLoggedOutError';
  }
}

export async function fetchQrUrl(schoolId: string): Promise<string | null> {
  const pageUrl = `${window.location.origin}/lectio/${schoolId}/indstillinger/studentIndstillinger.aspx`;

  const getResp = await lectioFetch(pageUrl, { credentials: 'include', lane: 'background' });
  const html = await getResp.text();
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');

  // Logged out of Lectio: don't POST the QR button against the login page.
  // (Background lane: redirects are not followed, so any redirect is a login bounce.)
  if (getResp.type === 'opaqueredirect' || (getResp.redirected && /login\.aspx/i.test(getResp.url)) || isSessionExpired(doc)) {
    throw new LectioLoggedOutError();
  }

  const form = doc.getElementById('aspnetForm') as HTMLFormElement | null;
  if (!form) return null;

  const formData = new URLSearchParams();
  for (const input of form.querySelectorAll('input[type="hidden"]')) {
    const name = (input as HTMLInputElement).name;
    const value = (input as HTMLInputElement).value;
    if (name) formData.set(name, value);
  }
  formData.set('__EVENTTARGET', 's$m$Content$Content$getQRcodeBtn');
  formData.set('__EVENTARGUMENT', '');

  const postResp = await lectioFetch(pageUrl, {
    method: 'POST',
    credentials: 'include', lane: 'background',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: formData.toString(),
  });

  if (postResp.type === 'opaqueredirect') return null;
  const postHtml = await postResp.text();
  const postDoc = parser.parseFromString(postHtml, 'text/html');

  // Find QR image src — LectioQRCode.Initialize(id, url, base64data, timeout)
  for (const script of postDoc.querySelectorAll('script')) {
    const text = script.textContent || '';
    const m = text.match(/LectioQRCode\.Initialize\(\s*'[^']*'\s*,\s*'([^']*)'\s*,\s*'([^']*)'/);
    if (m) {
      const imageUrl = m[1] || m[2];
      if (imageUrl) {
        return await decodeQrImage(imageUrl);
      }
    }
  }

  // Fallback: img in .qrKode-container
  const src = postDoc.querySelector('.qrKode-container img')?.getAttribute('src');
  if (src && src !== 'about:blank') {
    return await decodeQrImage(src);
  }

  return null;
}

/** Decode a QR code image (URL or data URI) and return its text content. */
async function decodeQrImage(imageUrl: string): Promise<string | null> {
  // Lectio-hosted QR images go through the session-safe image gate.
  const src = await lectioImageSrc(imageUrl);
  if (!src) throw new Error('Failed to load QR image');
  const img = new Image();
  img.crossOrigin = 'use-credentials';
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error('Failed to load QR image'));
    img.src = src;
  });

  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(img, 0, 0);

  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  // jsQR runs in the background (lib/qr-decode.ts) to keep it out of the
  // content-script bundle.
  const message: QrDecodeMessage = {
    type: QR_DECODE_MESSAGE_TYPE,
    width: imageData.width,
    height: imageData.height,
    rgba: bytesToBase64(imageData.data),
  };
  const response = (await browser.runtime.sendMessage(message)) as QrDecodeResponse | undefined;
  return response?.data || null;
}

// ── Session helpers ─────────────────────────────────────────────────────

export function isMobileDevice(device: string): boolean {
  return /mobil/i.test(device);
}

export function cleanDeviceName(device: string): string {
  return device.replace(/^Denne enhed:\s*/i, '').trim();
}

// ── Sessions parser (AdgangIndstillinger.aspx) ─────────────────────────

export function parseSessionsFromDoc(doc: Document): SessionEntry[] {
  const table = doc.getElementById('s_m_Content_Content_ForblivLoggetIndGV');
  if (!table) return [];

  const sessions: SessionEntry[] = [];
  const rows = table.querySelectorAll('tr');

  for (let i = 1; i < rows.length; i++) {
    const cells = rows[i].querySelectorAll('td');
    if (cells.length < 4) continue;

    const lastLogin = cells[0]?.textContent?.trim() || '';
    const created = cells[1]?.textContent?.trim() || '';
    const expiry = cells[2]?.textContent?.trim() || '';
    const device = cells[3]?.textContent?.trim() || '';
    const isCurrent = device.toLowerCase().startsWith('denne enhed');

    // Parse delete index from the delete link: __doPostBack('...','DEL$N').
    // Lectio GridView delete links may render via onclick rather than href —
    // check both.
    const deleteLink = cells[4]?.querySelector('a');
    const deleteAttr = deleteLink?.getAttribute('onclick')
      || deleteLink?.getAttribute('href') || '';
    const delMatch = deleteAttr.match(/DEL\$(\d+)/);
    const deleteIndex = delMatch ? parseInt(delMatch[1], 10) : i - 1;

    sessions.push({ lastLogin, created, expiry, device, isCurrent, deleteIndex });
  }

  return sessions;
}

export async function fetchSessionsData(schoolId: string): Promise<SessionEntry[]> {
  const url = `${window.location.origin}/lectio/${schoolId}/indstillinger/AdgangIndstillinger.aspx`;
  const resp = await lectioFetch(url, { credentials: 'include', lane: 'user' });
  const html = await resp.text();
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');
  return parseSessionsFromDoc(doc);
}

/** Delete a session by fetching fresh form state from AdgangIndstillinger, then POSTing the delete action. */
export async function deleteSession(schoolId: string, deleteIndex: number): Promise<SessionEntry[]> {
  const pageUrl = `${window.location.origin}/lectio/${schoolId}/indstillinger/AdgangIndstillinger.aspx`;

  // 1. GET fresh page to extract ASP.NET form fields
  const getResp = await lectioFetch(pageUrl, { credentials: 'include', lane: 'user' });
  const html = await getResp.text();
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');

  const form = doc.getElementById('aspnetForm') as HTMLFormElement | null;
  if (!form) throw new Error('Could not find aspnetForm');

  // 2. Build POST body from all hidden fields
  const formData = new URLSearchParams();
  const inputs = form.querySelectorAll('input[type="hidden"]');
  for (const input of inputs) {
    const name = (input as HTMLInputElement).name;
    const value = (input as HTMLInputElement).value;
    if (name) formData.set(name, value);
  }

  // Set the postback target
  formData.set('__EVENTTARGET', 's$m$Content$Content$ForblivLoggetIndGV');
  formData.set('__EVENTARGUMENT', `DEL$${deleteIndex}`);

  // 3. POST the delete
  const postResp = await lectioFetch(pageUrl, {
    method: 'POST',
    credentials: 'include', lane: 'user',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: formData.toString(),
  });

  // 4. Parse updated sessions from the response
  const postHtml = await postResp.text();
  const postDoc = parser.parseFromString(postHtml, 'text/html');
  return parseSessionsFromDoc(postDoc);
}
