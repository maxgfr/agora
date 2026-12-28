/** What localkeep's panel says otherwise in agora. Loaded with it, so out of ../ui/i18n.ts. */
import type { Lang } from "../ui/i18n";

export const PANEL: Record<Lang, Record<string, string>> = {
  en: {
    title: "Your storage",
    lead: "Whoever has the setup code, or the file and its passphrase, can vote as you. The storage sees your account, your IP address and when you open agora or change your groups, never what you vote. Your votes and the groups' events are not in it: they come back from the relays and the other members.",
    haveCode: "I already set this up on another device",
    keyWarning:
      "Keep it somewhere safe: without it nobody can open the backup, you included. Whoever has it, and can reach the storage, is you in your groups.",
    setupTitle: "Another device",
    setupWarning:
      "This code holds your storage's credentials and the key: whoever has it can read your groups and vote as you. Show it to your own devices only. Do not give it to another app: it would keep it outside agora's lock.",
  },
  fr: {
    title: "Votre stockage",
    lead: "Qui a le code de configuration, ou le fichier et sa phrase de passe, peut voter à votre place. Le stockage voit votre compte, votre adresse IP et quand vous ouvrez agora ou modifiez vos groupes, jamais ce que vous votez. Vos votes et les événements des groupes n'y sont pas : ils reviennent des relais et des autres membres.",
    haveCode: "J'ai déjà fait ce réglage sur un autre appareil",
    keyWarning:
      "Gardez-la en lieu sûr : sans elle, personne ne peut ouvrir la sauvegarde, vous compris. Qui l'a, et accède au stockage, est vous dans vos groupes.",
    setupTitle: "Un autre appareil",
    setupWarning:
      "Ce code contient les identifiants de votre stockage et la clé : qui l'a peut lire vos groupes et voter à votre place. Ne le montrez qu'à vos propres appareils. Ne le donnez pas à une autre app : elle le garderait hors du verrou d'agora.",
  },
};
