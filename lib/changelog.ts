/**
 * Student-facing release notes shown by the "Hvad er nyt" dialog
 * (components/WhatsNewDialog.tsx) once after an update.
 *
 * Keep this aligned with the extension section of
 * `plan/release/changelog.md` (and the website's /nyt page). Rules:
 * - one entry per released version, newest first;
 * - only things that are merged and shipping in that version;
 * - short, plain lines a student understands; no internal names;
 * - `da` and `en` say the same thing and have the same number of lines.
 *
 * A version without an entry shows nothing (hotfixes can skip it). After an
 * update the dialog lists every entry newer than the version the student last
 * saw, capped at MAX_WHATS_NEW_ENTRIES (lib/whats-new.ts).
 */

export interface ChangelogGroup {
  title: string;
  items: string[];
}

export interface ChangelogNotes {
  title: string;
  intro?: string;
  groups: ChangelogGroup[];
}

export interface ChangelogEntry {
  /** Extension version, as in package.json. */
  version: string;
  /** Release date, ISO yyyy-mm-dd. */
  date: string;
  da: ChangelogNotes;
  en: ChangelogNotes;
}

export const CHANGELOG: ChangelogEntry[] = [
  {
    version: '0.0.51',
    date: '2026-12-14',
    da: {
      title: 'Skema, beskeder og genveje',
      groups: [
        {
          title: 'Skema',
          items: [
            'Sammenlign dit skema med en vens eller en lærers og se, hvornår I begge har fri',
            'Mellemtimer vises direkte i skemaet',
            'Skjul hold, du ikke går på, så skemaet kun viser dine egne timer',
            'Arbejdsbyrde: en bjælke over hver dag viser, hvor meget elevtid der skal afleveres',
            'Se hvornår du starter og slutter næste skoledag, i skemaet og på forsiden',
          ],
        },
        {
          title: 'Notifikationer og beskeder',
          items: [
            'Nye notifikationer: lektier til i morgen, nyt fravær og timer, der kommer tilbage på skemaet',
            'Skabeloner til beskeder: gem tekster, du skriver tit, og indsæt dem med ét klik',
            'Fastgør vigtige beskedtråde øverst på listen',
          ],
        },
        {
          title: 'Hurtigere rundt',
          items: [
            'Tryk ⌘K / Ctrl+K for at søge efter sider, opgaver, beskeder, personer, hold og lokaler',
            'Indstillinger er delt op i kategorier og kan søges i',
            'En kort rundvisning for nye brugere, som du kan starte igen fra Indstillinger',
          ],
        },
      ],
    },
    en: {
      title: 'Timetable, messages and shortcuts',
      groups: [
        {
          title: 'Timetable',
          items: [
            "Compare your timetable with a friend's or a teacher's and see when you are both free",
            'Free periods are shown right in the timetable',
            "Hide classes you don't attend, so the timetable only shows your own lessons",
            'Workload: a bar above each day shows how much student time is due',
            'See when you start and finish the next school day, in the timetable and on the front page',
          ],
        },
        {
          title: 'Notifications and messages',
          items: [
            'New notifications: homework for tomorrow, new absence and lessons that are back on the timetable',
            'Message templates: save texts you write often and insert them with one click',
            'Pin important message threads to the top of the list',
          ],
        },
        {
          title: 'Get around faster',
          items: [
            'Press ⌘K / Ctrl+K to search pages, assignments, messages, people, classes and rooms',
            'Settings are split into categories and can be searched',
            'A short tour for new users, which you can restart from Settings',
          ],
        },
      ],
    },
  },
  {
    version: '0.0.50',
    date: '2026-12-14',
    da: {
      title: 'Den store opdatering',
      intro: 'BetterLectio må aldrig være dårligere end almindelig Lectio. Så først har vi rettet det, der drillede, og bagefter har vi bygget nyt.',
      groups: [
        {
          title: 'Nyt',
          items: [
            'Karakterer: vægtet snit, snit pr. niveau, kvotient-estimat og "hvad nu hvis"-tilstand',
            'Fravær: prognose med risikomærker, tendens og hvor mange moduler du kan misse før grænsen',
            'Kalender-abonnement: dit skema i Google Kalender, Apple Kalender eller Outlook',
            'Notifikationer, mens Lectio er åben: aflyste og ændrede timer, lokaler, beskeder, frister og karakterer',
            'Skema: lærerens titel på timen, dagens noter og flere detaljer i timens popup',
            'Forside: "I aften"-kort med lektier og frister til næste skoledag, egne to-dos og nedtællinger',
            'Opgaver: alle opgaver vises som standard, plus grupper for "Mangler" og "Venter på svar"',
          ],
        },
        {
          title: 'Mere stabil',
          items: [
            'Fravær-% virker igen efter Lectios opdatering',
            'Langt færre tilfældige log-ud',
            'Fejler en side, viser vi almindelig Lectio i stedet for en blank side',
            'Beskeder sendes aldrig dobbelt, og vi tjekker, at gem og aflever faktisk gik igennem',
            'Lektie-flueben forsvinder ikke længere, hvis synkroniseringen fejler',
          ],
        },
      ],
    },
    en: {
      title: 'The big update',
      intro: 'BetterLectio must never be worse than plain Lectio. So first we fixed what was broken, then we built new stuff.',
      groups: [
        {
          title: 'New',
          items: [
            'Grades: weighted average, averages per level, estimated GPA and a what-if mode',
            'Absence: forecast with risk badges, trend and how many lessons you can miss before the limit',
            'Calendar subscription: your timetable in Google Calendar, Apple Calendar or Outlook',
            'Notifications while Lectio is open: cancelled and changed lessons, rooms, messages, deadlines and grades',
            "Timetable: the teacher's lesson title, the day's notes and more detail in the lesson popup",
            'Front page: a "Tonight" card with homework and deadlines for the next school day, your own to-dos and countdowns',
            'Assignments: all assignments shown by default, plus "Missing" and "Awaiting feedback" groups',
          ],
        },
        {
          title: 'More reliable',
          items: [
            "Absence % works again after Lectio's update",
            'Far fewer random logouts',
            'If a page fails, we show regular Lectio instead of a blank page',
            'Messages are never sent twice, and we check that saves and hand-ins actually went through',
            'Homework checkmarks no longer disappear when syncing fails',
          ],
        },
      ],
    },
  },
];
