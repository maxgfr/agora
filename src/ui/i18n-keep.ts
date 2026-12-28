/** Strings of the backup, loaded with it. Same rules as ./i18n.ts. */
import { type Lang, lang } from "./i18n";

const dicts = {
  en: {
    keepTitle: "Backup and sync",
    keepHint:
      "Your groups and keys on a storage of your own (GitHub, GitLab, S3, a folder…) or in a file, encrypted here with pqbox before they leave. If you lose this device, you get your place in your groups back.",
    keepOpen: "Set up…",
  },
  fr: {
    keepTitle: "Sauvegarde et synchronisation",
    keepHint:
      "Vos groupes et vos clés sur un stockage à vous (GitHub, GitLab, S3, un dossier…) ou dans un fichier, chiffrés ici avec pqbox avant de partir. Si vous perdez cet appareil, vous retrouvez votre place dans vos groupes.",
    keepOpen: "Configurer…",
  },
} satisfies Record<Lang, Record<string, string>>;

export const t = (key: keyof (typeof dicts)["en"]): string => dicts[lang.value][key];
