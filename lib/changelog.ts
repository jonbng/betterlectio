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
    date: '2026-12-19',
    da: {
      title: 'Nye Beskeder og meget mere',
      groups: [
        {
          title: 'Beskeder',
          items: [
            'Beskeder er bygget om: skriv nye beskeder, svar, vedhæft filer og skift mappe uden at forlade siden',
            'Det, du skriver, gemmes automatisk, og med "Gem kladde" kan du finde beskeden igen under Kladder',
            'Slå lyd fra på tråde, og fastgør de vigtige øverst',
            'Søg efter lærere på initialer, og find dine favoritter og seneste modtagere hurtigt',
            'Skabeloner: gem tekster, du skriver tit, og indsæt dem med ét klik',
          ],
        },
        {
          title: 'Skema',
          items: [
            'Klik på ugenummeret for at hoppe til en hvilken som helst uge, eller skift uge med ← og → (T går til i dag)',
            'I timens popup kan du markere lektien som lavet, åbne spørgeskemaer og se videoer, billeder og filer',
            'Sammenlign dit skema med en vens eller en lærers og se, hvornår I begge har fri',
            'Mellemtimer vises i skemaet, og du kan skjule hold, du ikke går på',
            'En bjælke over hver dag viser, hvor meget elevtid der skal afleveres',
          ],
        },
        {
          title: 'Opgaver',
          items: [
            'Ny kalendervisning, så du kan se dine afleveringer måned for måned',
            'Lige efter dem, der mangler, kommer denne uge og de næste uger. Ældre uger ligger under "Tidligere uger"',
            'Se hvor mange opgaver hvert fag har, og få en nedtælling det sidste døgn før fristen',
            'Opgavefravær vises nu også på afleverede opgaver, fx hvis du har afleveret for sent',
            'Skjul afleverede opgaver på forsidens Opgaver-kort',
          ],
        },
        {
          title: 'Fravær',
          items: [
            'Giv den samme årsag til flere fravær på én gang',
            'Brug Lectios egne valg: Vis detaljer, Kun dette skoleår og Vis alle uger, og se dit fravær uge for uge',
            'Når du vælger en periode, viser tallene nu faktisk den periode',
            'Modulregnskaber viser de rigtige tal i stedet for 100 % afvigelse på alle fag',
          ],
        },
        {
          title: 'Forside og menu',
          items: [
            'Nyt kort på forsiden, "Brug for dig": manglende fraværsårsager, afleveringer og lektier samlet ét sted',
            'Søg…-knappen i menuen finder sider, opgaver, beskeder, personer, hold og lokaler (Ctrl K / ⌘K)',
            'Hjælp, Studiekort og Kontakt Lectio ligger i menuen, og du kan sende feedback med op til 3 billeder',
            'Knappen i browserens værktøjslinje viser din næste time og åbner den Lectio-fane, du allerede har åben (Chrome og Edge)',
            'Nye notifikationer: lektier til i morgen, nyt fravær og timer, der kommer tilbage på skemaet',
          ],
        },
        {
          title: 'Også nyt og rettet',
          items: [
            'Dokumenter: upload filer og lav mapper, også i en tom mappe, og søg kun i den mappe, du står i',
            'Vælger du en farve til et fag, slås Fagfarver til, så farven faktisk vises i skemaet',
            'Lokaler viser, hvor længe hvert lokale er ledigt, og personkort viser, hvor personen er lige nu',
            'Find Skema viser nu også grundforløbsklasser (fx 1g3), og holdsider har Lectios faner som Aktiviteter og Studieplan',
            'Bedre kontrast i Beskeder, også i mørkt tema',
          ],
        },
      ],
    },
    en: {
      title: 'New Messages and much more',
      groups: [
        {
          title: 'Messages',
          items: [
            'Messages are rebuilt: write new messages, reply, attach files and switch folders without leaving the page',
            'What you type is saved automatically, and with "Save draft" you can find the message again under Drafts',
            'Mute threads, and pin the important ones to the top',
            'Search for teachers by their initials, and quickly find your favourites and recent recipients',
            'Templates: save texts you write often and insert them with one click',
          ],
        },
        {
          title: 'Timetable',
          items: [
            'Click the week number to jump to any week, or switch weeks with ← and → (T goes to today)',
            'In the lesson popup you can mark the homework as done, open questionnaires and see videos, images and files',
            "Compare your timetable with a friend's or a teacher's and see when you are both free",
            "Free periods are shown in the timetable, and you can hide classes you don't attend",
            'A bar above each day shows how much student time is due',
          ],
        },
        {
          title: 'Assignments',
          items: [
            'New calendar view, so you can see your hand-ins month by month',
            'Right after the missing ones come this week and the next weeks. Older weeks are under "Earlier weeks"',
            'See how many assignments each subject has, and get a countdown in the last 24 hours before the deadline',
            'Assignment absence now also shows on handed-in assignments, for example when you handed in late',
            "Hide handed-in assignments on the front page's Assignments card",
          ],
        },
        {
          title: 'Absence',
          items: [
            'Give the same reason for several absences at once',
            "Use Lectio's own options: Show details, This school year only and Show all weeks, and see your absence week by week",
            'When you pick a period, the numbers now actually show that period',
            'Module accounts show the right numbers instead of 100 % deviation for every subject',
          ],
        },
        {
          title: 'Front page and menu',
          items: [
            'New card on the front page, "Needs you": missing absence reasons, hand-ins and homework in one place',
            'The Search… button in the menu finds pages, assignments, messages, people, classes and rooms (Ctrl K / ⌘K)',
            'Help, Student card and Contact Lectio are in the menu, and you can send feedback with up to 3 images',
            "The button in your browser's toolbar shows your next lesson and opens the Lectio tab you already have open (Chrome and Edge)",
            'New notifications: homework for tomorrow, new absence and lessons that are back on the timetable',
          ],
        },
        {
          title: 'Also new and fixed',
          items: [
            'Documents: upload files and create folders, even in an empty folder, and search only the folder you are in',
            'Picking a colour for a subject turns on Subject colors, so the colour actually shows in the timetable',
            'Rooms shows how long each room is free, and person cards show where the person is right now',
            "Find Schedule now also lists foundation-course classes (e.g. 1g3), and class pages have Lectio's tabs like Activities and Study plan",
            'Better contrast in Messages, also in dark mode',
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
