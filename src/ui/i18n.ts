/** UI strings, French and English. English until the visitor picks French. */
import { signal } from "@preact/signals";

const fr = {
  homeTitle: "agora : le vote anonyme en groupe, une personne, une voix",
  about: "À propos",
  tagline: "Décider ensemble, sans dire qui a voté quoi.",
  intro:
    "Des sondages et des actions communes pour un groupe : une personne réelle, une voix, et personne ne sait qui a voté quoi. Chiffré de bout en bout avec pqbox (échange de clés hybride post-quantique ML-KEM-1024 + P-384, XChaCha20-Poly1305), sans compte ni serveur.",
  createGroup: "Créer un groupe",
  joinGroup: "Rejoindre un groupe",
  yourGroups: "Vos groupes",
  noGroups: "Aucun groupe pour l'instant.",
  settings: "Paramètres",
  security: "Sécurité",
  source: "Code source",
  back: "Retour",
  cancel: "Annuler",
  copy: "Copier",
  copied: "Copié",
  copyFailed: "Copie refusée : sélectionnez le texte",
  share: "Partager",
  scan: "Scanner",
  save: "Enregistrer",
  saved: "Enregistré",
  members: "{n} membres",
  member1: "1 membre",
  pending: "En attente d'admission",
  loadingGroup: "Recherche du groupe sur le réseau…",
  // Create
  groupName: "Nom du groupe",
  groupNamePh: "Copropriété du 12, Collectif vélo…",
  groupAbout: "Description (facultatif)",
  yourName: "Votre pseudonyme dans le groupe",
  yourNameHint:
    "Les membres voient qui fait partie du groupe, jamais qui a voté quoi. Un pseudonyme suffit.",
  admission: "Comment entre-t-on ?",
  admissionHint:
    "C'est ce qui garantit qu'il y a une vraie personne derrière chaque voix. Vous pouvez activer les deux.",
  byVouch: "Parrainage",
  byVouchHint:
    "Un nouveau venu entre quand {k} membres se portent garants de lui (en personne, en scannant son code). Tant que le groupe compte moins de {k} membres, tous doivent le parrainer. Avec 1, l'appareil d'un deuxième membre confirme tout seul.",
  vouchCount: "Parrains requis",
  byTicket: "Mots de passe d'entrée (organisateur)",
  byTicketHint:
    "Vous vérifiez chaque personne à votre façon (en personne, sur une liste…) et lui donnez un mot de passe d'entrée à usage unique. Vous saurez à qui vous en avez donné un, jamais avec lequel chacun est entré : les votes restent anonymes. Vous devenez un tiers de confiance : un organisateur malhonnête pourrait créer de faux membres.",
  needOne: "Choisissez au moins un mode d'entrée.",
  create: "Créer le groupe",
  // Join
  joinTitle: "Rejoindre",
  pasteInvite: "Collez le lien d'invitation",
  invalidInvite: "Ce n'est pas un lien d'invitation agora.",
  join: "Rejoindre",
  invitedTo: "Vous êtes invité dans",
  // Group
  tabPolls: "Sondages",
  tabActions: "Actions",
  tabMembers: "Membres",
  waitingRelay: "{n} envoi(s) anonyme(s) pas encore parti(s) : aucun relais ne les a pris",
  waitingRelayHint:
    "L'application réessaie toute seule. Elle ne les donne pas d'elle-même aux membres connectés à vous : ils sauraient que ces votes ou ces engagements viennent de vous.",
  sendToPeers: "Les envoyer quand même aux {n} membre(s) connecté(s)",
  moveDoubt:
    "Cet appareil ne peut pas dire quelle liste de membres est la bonne : plusieurs circulent, ou le groupe a changé de règles sans lui. Demandez un lien d'invitation récent à un membre que vous connaissez, et ouvrez-le ici.",
  noKeyYet:
    "Vous pourrez voter et proposer quand un membre vous aura donné la clé du groupe (onglet Membres, « À confirmer »).",
  relaysOnline: "Relais connectés",
  relaysOffline: "Relais hors ligne",
  peers: "{n} pair(s) en direct",
  verifying: "Vérification des signatures {done}/{total}",
  leave: "Quitter le groupe",
  leaveConfirm: "Supprimer ce groupe de cet appareil ? Vos clés seront perdues.",
  // Admission
  notMemberYet: "Vous n'êtes pas encore membre",
  notMemberHint: "Vous pouvez lire le groupe, mais pas encore voter. Faites-vous admettre :",
  vouchPath: "Par parrainage",
  vouchPathHint: "Il vous faut {k} parrain(s). Vous entrez automatiquement dès que vous les avez.",
  inPerson: "Ou en personne",
  inPersonHint: "Montrez ce code à un membre : il le scanne avec le bouton Scanner.",
  vouchesReceived: "Parrainages reçus : {n}/{k}",
  fingerprintHint:
    "À distance ? Envoyez le code, puis comparez ces emojis de vive voix avec la personne qui vous parraine.",
  ticketPath: "Avec un mot de passe d'entrée",
  ticketPathHint:
    "Un organisateur vous a vérifié ? Il vous donne un mot de passe d'entrée : tapez-le ici.",
  requestTicket: "Demander un ticket",
  yourRequest: "Votre demande, à montrer à l'organisateur",
  pasteAnswer: "Code de réponse de l'organisateur",
  delayAdmit: "Attendre un peu avant d'entrer (recommandé)",
  delayAdmitHint:
    "Vous entrez entre 10 secondes et 3 minutes plus tard, au hasard : l'organisateur ne peut pas relier l'heure où il a signé à votre arrivée, donc à vos votes.",
  validateTicket: "Valider le ticket",
  invalidAnswer: "Cette réponse ne correspond pas à votre demande.",
  admitPublishing: "Admission en cours de publication…",
  admitCountdown: "Ticket valide : vous entrez dans le groupe dans {t}",
  admitCountdownHint:
    "Cette attente est voulue (elle protège votre anonymat face à l'organisateur). Vous pouvez quitter l'appli, l'entrée se fera à la prochaine ouverture.",
  admitNow: "Entrer maintenant",
  entryPassword: "Mot de passe d'entrée",
  relaysAnswering: "Relais qui répondent : {n}/{total}",
  searchingLong:
    "Toujours rien ? Le groupe arrive dès qu'un relais ou un membre en ligne répond. Vérifiez votre connexion, ou demandez à un membre d'ouvrir l'appli en même temps : vos appareils se synchroniseront directement. Si le lien est ancien, demandez-en un nouveau.",
  enter: "Entrer",
  passwordUnknown:
    "Ce mot de passe n'est pas (encore) connu dans ce groupe. Vérifiez-le, ou réessayez dans un instant s'il vient d'être créé.",
  passwordUsed: "Ce mot de passe a déjà servi. Demandez-en un autre à l'organisateur.",
  scannedMethodNewcomer: "Autre méthode : demander un ticket à faire scanner",
  scannedMethod: "Autre méthode : signer une demande scannée",
  scannedMethodHint:
    "La personne clique sur « Demander un ticket » et vous montre le code : collez-le ou scannez-le ici, puis montrez-lui la réponse.",
  passwordCount: "Combien de mots de passe",
  makePassword: "Créer un mot de passe",
  makePasswords: "Créer {n} mots de passe",
  passwordsUsed: "{used} utilisé(s) sur {n}",
  // Polls
  newPoll: "Nouveau sondage",
  question: "Question",
  options: "Réponses",
  optionN: "Réponse {n}",
  addOption: "Ajouter une réponse",
  multi: "Plusieurs réponses possibles",
  closesIn: "Clôture dans",
  publish: "Publier",
  noPolls: "Aucun sondage pour l'instant.",
  voters: "{n}/{m} ont voté",
  closed: "Clos",
  open: "Ouvert",
  closesAt: "Clôture {t}",
  vote: "Voter",
  changeVote: "Changer mon vote",
  yesStays: "Un oui à une exclusion ne se reprend pas.",
  yourVote: "Vous avez voté : {c}",
  notInRing: "Vous n'étiez pas membre à la création de ce sondage.",
  didNotVote: "Vous n'avez pas voté avant la clôture.",
  closedMeanwhile: "C'était clos avant votre envoi : ce choix n'a pas été envoyé.",
  ringNote:
    "Électeurs possibles : {n} membres, fixés à la création. Chaque voix porte une signature d'anneau : elle prouve qu'elle vient de l'un d'eux, une seule fois, sans dire lequel.",
  motionNeeds: "Il faut {n} oui pour qu'elle passe (plus de la moitié des membres).",
  motionOmits:
    "Attention : cette motion laisse de côté {n} membre(s). Ils comptent quand même dans la majorité.",
  ringPartial: "Attention : ce sondage n'inclut que {n} des {m} membres de l'époque.",
  motion: "Motion d'exclusion",
  motionAbout: "Exclure {name} ?",
  motionHint:
    "Adoptée si plus de la moitié des membres votent oui avant la clôture. La personne exclue ne pourra plus voter ni lire ce qui suit.",
  passed: "Adoptée",
  rejected: "Rejetée",
  yes: "Oui",
  no: "Non",
  // Actions
  newAction: "Nouvelle action",
  actionTitle: "L'action",
  actionTitlePh: "Assister à l'AG, faire grève le 12…",
  actionDetails: "Détails (facultatif)",
  threshold: "Elle a lieu si au moins",
  thresholdUnit: "membres s'engagent",
  noActions: "Aucune action pour l'instant.",
  pledged: "{n}/{t} engagés",
  reached: "Seuil atteint : l'action a lieu",
  notReached: "Seuil pas encore atteint",
  pledge: "Je m'engage",
  unpledge: "Je me retire",
  youPledged: "Vous êtes engagé.",
  actionHint:
    "Les engagements sont anonymes : on voit combien de membres s'engagent, jamais qui. Chacun ne compte qu'une fois.",
  // Members
  vouchSomeoneHint: "Ne parrainez que quelqu'un que vous avez identifié : vous engagez votre nom.",
  invalidCard: "Ce n'est pas un code de membre agora.",
  personCode: "Code de la personne",
  checkPerson: "Vérifiez avec la personne",
  vouchFor: "Parrainer {name}",
  vouched: "Parrainage publié.",
  alreadyMember: "Cette personne est déjà membre.",
  unnamed: "Membre anonyme",
  viaFounder: "fondateur",
  viaVouch: "parrainé par {names}",
  viaTicket: "entré avec un ticket",
  you: "vous",
  lateTitle: "À confirmer",
  lateHint:
    "Ces personnes sont membres, mais la clé du groupe ne leur est pas envoyée toute seule : la dernière exclusion ne les connaissait pas (elles ont pu entrer en même temps, ou quelqu'un a pu antidater leur entrée), ou leur application a transmis une clé à une personne exclue. Demandez-leur de mettre l'application à jour avant de la leur donner.",
  giveKey: "Donner la clé à {name}",
  oldRulesTitle: "Règles de vote à mettre à jour",
  oldRulesFounder:
    "Ce groupe suit les premières règles : une personne seule peut y faire exclure quelqu'un, et un exclu peut revenir. Vérifiez la liste des membres ci-dessous, puis proposez les nouvelles règles. Elles s'appliquent quand l'appareil de chaque membre a donné son accord, ce qu'il fait tout seul une fois l'application à jour. Rien n'est perdu.",
  oldRulesMember:
    "Ce groupe suit les premières règles : une personne seule peut y faire exclure quelqu'un, et un exclu peut revenir. Seul son fondateur peut proposer les nouvelles.",
  useNewRules: "Proposer les nouvelles règles",
  movePending: "Nouvelles règles proposées : {n} appareil(s) attendu(s)",
  moveAlmost:
    "Tous les appareils ont accepté les nouvelles règles. Elles s'appliquent dès que la plupart l'ont confirmé.",
  movePendingHint:
    "Ces membres n'ont pas ouvert l'application depuis, ou ne l'ont pas mise à jour. D'ici là, les premières règles s'appliquent à tout le monde. Si l'un d'eux n'utilise plus le groupe, proposez son exclusion : la proposition repart ensuite sans lui.",
  excludedMembers: "Membres exclus",
  proposeExclusion: "Proposer l'exclusion",
  excludeConfirm:
    "Proposer d'exclure {name} ? Tout le groupe verra la motion, et elle ne peut pas être retirée.",
  // Invite
  inviteTitle: "Lien d'invitation",
  inviteHint:
    "Toute personne qui a ce lien peut lire le groupe et demander à entrer, mais ne peut voter qu'une fois admise. Envoyez-le par un canal de confiance.",
  ticketDesk: "Mots de passe d'entrée (organisateur)",
  ticketDeskHint:
    "Pour quelqu'un que vous avez vérifié vous-même (pièce d'identité, liste d'adhérents, en personne) et que personne ne peut parrainer : créez un mot de passe et donnez-le-lui, de vive voix, sur papier ou par message. Il le tape dans l'appli et entre. Chacun ne sert qu'une fois, et vous ne saurez jamais lequel a servi à quel membre : ses votes restent anonymes, même pour vous.",
  pasteRequest: "Demande de ticket",
  invalidRequest: "Ce n'est pas une demande de ticket.",
  signTicket: "Signer le ticket",
  answerFor: "Réponse à montrer à la personne",
  served: "Tickets signés sur cet appareil : {n}",
  admittedByTicket: "Membres entrés avec un ticket : {n}",
  exportOrganizer: "Clé d'organisateur",
  exportOrganizerHint:
    "Pour signer depuis un autre appareil ou confier le guichet à un co-organisateur. Gardez-la secrète : elle permet d'admettre des membres.",
  importOrganizer: "Importer une clé d'organisateur",
  invalidOrganizer: "Ce n'est pas une clé d'organisateur de ce groupe.",
  checkCard: "Vérifier la carte",
  pasteTheirCode: "Coller son code",
  // Settings
  language: "Langue",
  lockTitle: "Verrou de l'appareil",
  lockHint:
    "Chiffre vos groupes et vos clés sur cet appareil avec une phrase de passe (Argon2id, puis XChaCha20-Poly1305 avec pqbox). Sans elle, toute personne qui a accès à l'appareil peut voter à votre place.",
  passphrase: "Phrase de passe",
  passphraseRepeat: "Répétez-la",
  mismatch: "Les deux phrases diffèrent.",
  setLock: "Verrouiller",
  removeLock: "Retirer le verrou",
  lockedOn: "Verrou actif.",
  keepFailed: "Impossible d'ouvrir cette partie. Rechargez la page, puis réessayez.",
  unlockTitle: "Déverrouiller",
  unlock: "Déverrouiller",
  wrongPassphrase: "Phrase de passe incorrecte.",
  network: "Réseau",
  relays: "Relais Nostr (un par ligne)",
  relaysHint:
    "Ils stockent les événements chiffrés du groupe pour les membres hors ligne. Ils ne voient qu'un identifiant opaque et du chiffré.",
  trackers: "Trackers WebTorrent (un par ligne)",
  useTrackers: "Utiliser aussi les trackers pour trouver les pairs",
  stun: "Serveurs STUN (un par ligne)",
  relayOnlyLabel: "Ne jamais révéler mon adresse IP aux pairs (TURN obligatoire)",
  turn: "Serveur TURN (facultatif)",
  badServer: "Rien n'est enregistré : « {a} » n'est pas une adresse valable ici.",
  defaultServers: "Serveurs par défaut",
  wipe: "Tout effacer sur cet appareil",
  wipeConfirm: "Effacer tous vos groupes et vos clés de cet appareil ?",
  wipeFailed:
    "Rien n'a été effacé : le navigateur a refusé. Fermez les autres onglets, puis réessayez.",
  updateReady: "Une nouvelle version est prête.",
  reload: "Recharger",
  bootError: "Le stockage du navigateur est indisponible (navigation privée ?).",
  hours: "{n} h",
  days: "{n} j",
  never: "jamais",
  cameraUnavailable: "Caméra indisponible. Collez le code à la place.",
  cameraPreview: "Aperçu de la caméra pour scanner un QR code",
  saveFailed: "Impossible d'enregistrer sur cet appareil (stockage plein ou indisponible).",
  settingsNotStored:
    "Le stockage de ce site est plein ou indisponible : ces réglages s'appliquent, mais seront perdus au rechargement.",
  elsewhereTitle: "agora est ouvert dans un autre onglet",
  elsewhereHint:
    "Un seul onglet à la fois, pour que deux onglets n'écrasent pas vos groupes. Fermez l'autre, ou utilisez celui-ci.",
  useHere: "Utiliser cet onglet",
  actionFailed: "Échec",
  pollNotHere: "Ce sondage n'est pas (encore) arrivé sur cet appareil.",
  scanTitle: "Scanner un code",
  scanHint:
    "Un lien d'invitation, la carte d'un nouveau venu, une demande ou une réponse de ticket : agora ouvre le bon écran.",
  orPaste: "Ou collez le code",
  openCode: "Ouvrir",
  close: "Fermer",
  codeUnknown: "Ce n'est pas un code agora.",
  codeOtherGroup: "Ce code est pour un groupe qui n'est pas sur cet appareil.",
  codeWrongGroup: "Ce code est pour un autre groupe.",
  openGroupFirst: "Ancien format de code : ouvrez d'abord le groupe concerné, puis scannez-le là.",
  notMemberThere:
    "Vous ne pouvez pas parrainer dans ce groupe (pas membre, ou parrainage désactivé).",
  notOrganizerThere: "Vous n'êtes pas organisateur de ce groupe sur cet appareil.",
  noTicketPending: "Aucune demande de ticket en attente pour ce groupe.",
  askMember: "Demander à un membre",
  askMemberHint:
    "Tapez le pseudonyme exact d'un membre qui vous connaît : lui seul reçoit votre demande, chiffrée, et vous entrez dès qu'il vous parraine. Par discrétion, l'appli ne dit jamais si ce pseudonyme existe.",
  askMemberLabel: "Pseudonyme du membre",
  askMemberPh: "Son pseudonyme",
  yourEmojis: "Vos emojis, que le membre doit voir aussi :",
  sendRequest: "Envoyer la demande",
  askedPending: "Demande envoyée à {name} · en cours",
  askedDone: "{name} vous a parrainé",
  requestsTitle: "Demandes en cours",
  requestsHint:
    "Ces personnes vous demandent de les parrainer. Avant d'accepter, comparez les emojis avec ceux affichés chez elles (de vive voix, ou par un appel).",
  requestsCount: "{n} demande(s) de parrainage en cours",
  ignore: "Ignorer",
  retry: "Réessayer",
  diagTitle: "Diagnostic",
  diagHint:
    "Si l'appli se fige, ces mesures aident à comprendre pourquoi. Elles restent sur cet appareil ; le rapport ne contient ni groupe, ni nom, ni vote.",
  diagNoBlock: "Aucun blocage de l'affichage relevé.",
  diagWorst: "Plus long blocage : {ms} ms ({n} relevé(s) au-delà de 300 ms)",
  diagWorker: "Redémarrages du vérificateur de signatures : {n}",
  diagStorage: "Erreurs de stockage : {n}",
  diagReconnects: "Reconnexions après mise en veille : {n}",
  diagCopy: "Copier le rapport",
  addPeople: "Ajouter quelqu'un",
  stepInvite: "1. Envoyez-lui le lien d'invitation",
  stepVouch: "2. Parrainez-la",
  stepVouchHint:
    "Elle vous le demande depuis l'appli (sa demande apparaît en haut de cette page), ou vous scannez sa carte avec le bouton Scanner, ou vous collez son code ici.",
  stepTicket: "2. Ou donnez-lui un mot de passe d'entrée",
  stepTicketHint:
    "Si personne ne peut la parrainer : vérifiez qui elle est, créez-lui un mot de passe ci-dessous et donnez-le-lui.",
  showQr: "Afficher le QR code",
  hideQr: "Masquer le QR code",
  forgotPassphrase: "Phrase de passe oubliée ?",
  forgotPassphraseHint:
    "Elle ne peut pas être retrouvée : sans elle, vos groupes et vos clés sur cet appareil sont illisibles. Vous pouvez tout effacer et recommencer (vous devrez être réinvité et réadmis).",
  youWereExcluded: "Vous avez été exclu de ce groupe",
  youWereExcludedHint:
    "Une motion d'exclusion a été adoptée. Vous ne pouvez plus voter, et ce qui est publié dans le groupe désormais vous est illisible.",
  groupNotFound: "Groupe introuvable",
  groupNotFoundHint:
    "Ce groupe n'est pas sur cet appareil. Pour le rejoindre, ouvrez son lien d'invitation.",
};

type Dict = typeof fr;
export type Key = keyof Dict;

const en: Dict = {
  homeTitle: "agora: anonymous voting for a group, one person one vote",
  about: "About",
  tagline: "Decide together, without saying who voted what.",
  intro:
    "Polls and collective actions for a group: one real person, one vote, and nobody knows who voted what. End-to-end encrypted with pqbox (ML-KEM-1024 + P-384 hybrid post-quantum key exchange, XChaCha20-Poly1305), no account, no server.",
  createGroup: "Create a group",
  joinGroup: "Join a group",
  yourGroups: "Your groups",
  noGroups: "No groups yet.",
  settings: "Settings",
  security: "Security",
  source: "Source code",
  back: "Back",
  cancel: "Cancel",
  copy: "Copy",
  copied: "Copied",
  copyFailed: "Not copied: select the text",
  share: "Share",
  scan: "Scan",
  save: "Save",
  saved: "Saved",
  members: "{n} members",
  member1: "1 member",
  pending: "Waiting for admission",
  loadingGroup: "Looking for the group on the network…",
  groupName: "Group name",
  groupNamePh: "Building 12 owners, Bike collective…",
  groupAbout: "Description (optional)",
  yourName: "Your pseudonym in the group",
  yourNameHint:
    "Members see who belongs to the group, never who voted what. A pseudonym is enough.",
  admission: "How do people get in?",
  admissionHint:
    "This is what makes sure a real person stands behind each vote. You can turn on both.",
  byVouch: "Vouching",
  byVouchHint:
    "A newcomer gets in once {k} members vouch for them (in person, by scanning their code). While the group has fewer than {k} members, all of them must vouch. With 1, a second member's device confirms by itself.",
  vouchCount: "Vouches needed",
  byTicket: "Entry passwords (organizer)",
  byTicketHint:
    "You check each person your own way (in person, against a list…) and give them a one-time entry password. You will know whom you gave one to, never which one each used: votes stay anonymous. You become a trusted party: a dishonest organizer could create fake members.",
  needOne: "Pick at least one way in.",
  create: "Create the group",
  joinTitle: "Join",
  pasteInvite: "Paste the invitation link",
  invalidInvite: "This is not an agora invitation link.",
  join: "Join",
  invitedTo: "You are invited to",
  tabPolls: "Polls",
  tabActions: "Actions",
  tabMembers: "Members",
  waitingRelay: "{n} anonymous event(s) not out yet: no relay took them",
  waitingRelayHint:
    "The app keeps trying. It does not hand them by itself to the members connected to you: they would know these votes or pledges are yours.",
  sendToPeers: "Send them anyway to the {n} connected member(s)",
  moveDoubt:
    "This device cannot tell which list of members is right: several are going around, or the group changed its rules without it. Ask a member you know for a fresh invitation link, and open it here.",
  noKeyYet:
    'You can vote and propose once a member gives you the group\'s key (Members tab, "To confirm").',
  relaysOnline: "Relays connected",
  relaysOffline: "Relays offline",
  peers: "{n} live peer(s)",
  verifying: "Checking signatures {done}/{total}",
  leave: "Leave the group",
  leaveConfirm: "Remove this group from this device? Your keys will be lost.",
  notMemberYet: "You are not a member yet",
  notMemberHint: "You can read the group, but not vote yet. Get admitted:",
  vouchPath: "By vouching",
  vouchPathHint: "You need {k} vouch(es). You get in automatically once you have them.",
  inPerson: "Or in person",
  inPersonHint: "Show this code to a member: they scan it with the Scan button.",
  vouchesReceived: "Vouches received: {n}/{k}",
  fingerprintHint:
    "Remotely? Send the code, then compare these emojis out loud with the person vouching for you.",
  ticketPath: "With an entry password",
  ticketPathHint: "Checked by an organizer? They give you an entry password: type it here.",
  requestTicket: "Ask for a ticket",
  yourRequest: "Your request, to show the organizer",
  pasteAnswer: "The organizer's answer code",
  delayAdmit: "Wait a little before joining (recommended)",
  delayAdmitHint:
    "You join at a random moment 10 seconds to 3 minutes later: the organizer cannot match the time they signed with your arrival, so with your votes.",
  validateTicket: "Use the ticket",
  invalidAnswer: "This answer does not match your request.",
  admitPublishing: "Publishing your admission…",
  admitCountdown: "Valid ticket: you join the group in {t}",
  admitCountdownHint:
    "This wait is on purpose (it protects your anonymity from the organizer). You can leave the app: you will join when it opens next.",
  admitNow: "Join now",
  entryPassword: "Entry password",
  relaysAnswering: "Relays answering: {n}/{total}",
  searchingLong:
    "Still nothing? The group arrives as soon as a relay or an online member answers. Check your connection, or ask a member to open the app at the same time: your devices will sync directly. If the link is old, ask for a new one.",
  enter: "Join",
  passwordUnknown:
    "This password is not known in this group (yet). Check it, or try again in a moment if it was just made.",
  passwordUsed: "This password was already used. Ask the organizer for another one.",
  scannedMethodNewcomer: "Another way: ask for a ticket to be scanned",
  scannedMethod: "Another way: sign a scanned request",
  scannedMethodHint:
    'The person taps "Ask for a ticket" and shows you the code: paste or scan it here, then show them the answer.',
  passwordCount: "How many passwords",
  makePassword: "Make a password",
  makePasswords: "Make {n} passwords",
  passwordsUsed: "{used} used of {n}",
  newPoll: "New poll",
  question: "Question",
  options: "Answers",
  optionN: "Answer {n}",
  addOption: "Add an answer",
  multi: "Several answers allowed",
  closesIn: "Closes in",
  publish: "Publish",
  noPolls: "No polls yet.",
  voters: "{n}/{m} voted",
  closed: "Closed",
  open: "Open",
  closesAt: "Closes {t}",
  vote: "Vote",
  changeVote: "Change my vote",
  yesStays: "A yes to an exclusion cannot be taken back.",
  yourVote: "You voted: {c}",
  notInRing: "You were not a member when this poll was created.",
  didNotVote: "You did not vote before it closed.",
  closedMeanwhile: "It closed before you sent this: your choice was not sent.",
  ringNote:
    "Possible voters: {n} members, fixed when the poll was created. Each vote carries a ring signature: it proves it comes from one of them, only once, without saying which.",
  motionNeeds: "It takes {n} yes to pass (more than half of the members).",
  motionOmits: "Note: this motion leaves out {n} member(s). They still count towards the majority.",
  ringPartial: "Note: this poll only includes {n} of the {m} members at the time.",
  motion: "Motion to exclude",
  motionAbout: "Exclude {name}?",
  motionHint:
    "Passes if more than half of the members vote yes before it closes. The excluded person can no longer vote nor read what follows.",
  passed: "Passed",
  rejected: "Rejected",
  yes: "Yes",
  no: "No",
  newAction: "New action",
  actionTitle: "The action",
  actionTitlePh: "Attend the meeting, strike on the 12th…",
  actionDetails: "Details (optional)",
  threshold: "It happens if at least",
  thresholdUnit: "members commit",
  noActions: "No actions yet.",
  pledged: "{n}/{t} committed",
  reached: "Threshold reached: the action is on",
  notReached: "Threshold not reached yet",
  pledge: "I'm in",
  unpledge: "Withdraw",
  youPledged: "You are committed.",
  actionHint:
    "Commitments are anonymous: everyone sees how many members are in, never who. Each counts once.",
  vouchSomeoneHint: "Only vouch for someone you have identified: your name is on it.",
  invalidCard: "This is not an agora member code.",
  personCode: "The person's code",
  checkPerson: "Check with the person",
  vouchFor: "Vouch for {name}",
  vouched: "Vouch published.",
  alreadyMember: "This person is already a member.",
  unnamed: "Anonymous member",
  viaFounder: "founder",
  viaVouch: "vouched for by {names}",
  viaTicket: "joined with a ticket",
  you: "you",
  lateTitle: "To confirm",
  lateHint:
    "These people are members, but the group's key does not go to them by itself: the last exclusion did not know of them (they may have come in at the same time, or someone may have backdated their entry), or their app passed a key on to someone excluded. Ask them to update the app before giving it to them.",
  giveKey: "Give the key to {name}",
  oldRulesTitle: "Voting rules to update",
  oldRulesFounder:
    "This group follows the first rules: one person alone can have someone excluded, and an excluded person can come back. Check the members below, then propose the new rules. They apply once every member's device has agreed, which it does by itself when the app is up to date. Nothing is lost.",
  oldRulesMember:
    "This group follows the first rules: one person alone can have someone excluded, and an excluded person can come back. Only its founder can propose the new ones.",
  useNewRules: "Propose the new rules",
  movePending: "New rules proposed: waiting for {n} device(s)",
  moveAlmost:
    "Every device agreed to the new rules. They apply as soon as most of them confirm it.",
  movePendingHint:
    "These members have not opened the app since, or have not updated it. Until they do, the first rules apply to everyone. If one of them no longer uses the group, propose their exclusion: the proposal then goes out again without them.",
  excludedMembers: "Excluded members",
  proposeExclusion: "Propose exclusion",
  excludeConfirm:
    "Propose to exclude {name}? The whole group will see the motion, and it cannot be taken back.",
  inviteTitle: "Invitation link",
  inviteHint:
    "Anyone with this link can read the group and ask to join, but can only vote once admitted. Send it over a channel you trust.",
  ticketDesk: "Entry passwords (organizer)",
  ticketDeskHint:
    "For someone you checked yourself (an ID, a membership list, in person) whom nobody can vouch for: make a password and give it to them, out loud, on paper or by message. They type it in the app and they are in. Each works once, and you will never know which one let in which member: their votes stay anonymous, even to you.",
  pasteRequest: "Ticket request",
  invalidRequest: "This is not a ticket request.",
  signTicket: "Sign the ticket",
  answerFor: "Answer to show the person",
  served: "Tickets signed on this device: {n}",
  admittedByTicket: "Members who joined with a ticket: {n}",
  exportOrganizer: "Organizer key",
  exportOrganizerHint:
    "To sign from another device or hand the desk to a co-organizer. Keep it secret: it admits members.",
  importOrganizer: "Import an organizer key",
  invalidOrganizer: "This is not an organizer key of this group.",
  checkCard: "Check the card",
  pasteTheirCode: "Paste their code",
  language: "Language",
  lockTitle: "Device lock",
  lockHint:
    "Encrypts your groups and keys on this device with a passphrase (Argon2id, then XChaCha20-Poly1305 with pqbox). Without it, anyone with access to the device can vote as you.",
  passphrase: "Passphrase",
  passphraseRepeat: "Repeat it",
  mismatch: "The two passphrases differ.",
  setLock: "Lock",
  removeLock: "Remove the lock",
  lockedOn: "Lock on.",
  keepFailed: "This part could not be opened. Reload the page, then try again.",
  unlockTitle: "Unlock",
  unlock: "Unlock",
  wrongPassphrase: "Wrong passphrase.",
  network: "Network",
  relays: "Nostr relays (one per line)",
  relaysHint:
    "They store the group's encrypted events for members who are offline. They only see an opaque tag and ciphertext.",
  trackers: "WebTorrent trackers (one per line)",
  useTrackers: "Also use trackers to find peers",
  stun: "STUN servers (one per line)",
  relayOnlyLabel: "Never reveal my IP address to peers (requires TURN)",
  turn: "TURN server (optional)",
  badServer: 'Nothing was saved: "{a}" is not a valid address here.',
  defaultServers: "Default servers",
  wipe: "Erase everything on this device",
  wipeConfirm: "Erase all your groups and keys from this device?",
  wipeFailed: "Nothing was erased: the browser refused. Close the other tabs, then try again.",
  updateReady: "A new version is ready.",
  reload: "Reload",
  bootError: "Browser storage is unavailable (private browsing?).",
  hours: "{n} h",
  days: "{n} d",
  never: "never",
  cameraUnavailable: "Camera unavailable. Paste the code instead.",
  cameraPreview: "Camera preview for QR scanning",
  saveFailed: "Could not save on this device (storage full or unavailable).",
  settingsNotStored:
    "Storage for this site is full or unavailable: these settings apply now, but will be lost on reload.",
  elsewhereTitle: "agora is open in another tab",
  elsewhereHint:
    "One tab at a time, so two tabs do not overwrite your groups. Close the other one, or use this one.",
  useHere: "Use this tab",
  actionFailed: "Failed",
  pollNotHere: "This poll has not reached this device (yet).",
  scanTitle: "Scan a code",
  scanHint:
    "An invitation link, a newcomer's card, a ticket request or answer: agora opens the right screen.",
  orPaste: "Or paste the code",
  openCode: "Open",
  close: "Close",
  codeUnknown: "This is not an agora code.",
  codeOtherGroup: "This code is for a group that is not on this device.",
  codeWrongGroup: "This code is for another group.",
  openGroupFirst: "Old code format: open the group it is for first, then scan it there.",
  notMemberThere: "You cannot vouch in this group (not a member, or vouching is off).",
  notOrganizerThere: "You are not an organizer of this group on this device.",
  noTicketPending: "No ticket request waiting in this group.",
  askMember: "Ask a member",
  askMemberHint:
    "Type the exact pseudonym of a member who knows you: only they get your request, encrypted, and you are in as soon as they vouch. To stay discreet, the app never says whether that pseudonym exists.",
  askMemberLabel: "The member's pseudonym",
  askMemberPh: "Their pseudonym",
  yourEmojis: "Your emojis, which the member should see too:",
  sendRequest: "Send the request",
  askedPending: "Request sent to {name} · pending",
  askedDone: "{name} vouched for you",
  requestsTitle: "Pending requests",
  requestsHint:
    "These people ask you to vouch for them. Before you accept, compare the emojis with the ones on their screen (in person, or over a call).",
  requestsCount: "{n} pending vouch request(s)",
  ignore: "Ignore",
  retry: "Retry",
  diagTitle: "Diagnostics",
  diagHint:
    "If the app freezes, these measures help find out why. They stay on this device; the report holds no group, name or vote.",
  diagNoBlock: "No display stall recorded.",
  diagWorst: "Longest stall: {ms} ms ({n} recorded above 300 ms)",
  diagWorker: "Signature checker restarts: {n}",
  diagStorage: "Storage errors: {n}",
  diagReconnects: "Reconnections after sleep: {n}",
  diagCopy: "Copy the report",
  addPeople: "Add someone",
  stepInvite: "1. Send them the invitation link",
  stepVouch: "2. Vouch for them",
  stepVouchHint:
    "They ask you from the app (their request shows at the top of this page), or you scan their card with the Scan button, or paste their code here.",
  stepTicket: "2. Or give them an entry password",
  stepTicketHint:
    "If nobody can vouch for them: check who they are, make them a password below and give it to them.",
  showQr: "Show the QR code",
  hideQr: "Hide the QR code",
  forgotPassphrase: "Forgot the passphrase?",
  forgotPassphraseHint:
    "It cannot be recovered: without it, your groups and keys on this device cannot be read. You can erase everything and start over (you will need to be invited and admitted again).",
  youWereExcluded: "You were excluded from this group",
  youWereExcludedHint:
    "A motion to exclude passed. You can no longer vote, and what the group says from now on cannot be read by you.",
  groupNotFound: "Group not found",
  groupNotFoundHint: "This group is not on this device. To join it, open its invitation link.",
};

export type Lang = "fr" | "en";
const dicts: Record<Lang, Dict> = { fr, en };

/** `?lang=fr` in the address, as the French page links here: the language of this visit, never saved. */
function askedLang(): Lang | null {
  const asked =
    typeof location === "undefined" ? null : new URLSearchParams(location.search).get("lang");
  return asked === "en" || asked === "fr" ? asked : null;
}

/** Takes `?lang=` out of the address: a language picked here wins over it, after a reload too. */
function forgetAskedLang(): void {
  const url = new URL(location.href);
  if (!url.searchParams.has("lang")) return;
  url.searchParams.delete("lang");
  history.replaceState(history.state, "", url);
}

function initial(): Lang {
  const asked = askedLang();
  if (asked) return asked;
  try {
    const saved = localStorage.getItem("agora.lang");
    if (saved === "fr" || saved === "en") return saved;
  } catch {
    // no storage
  }
  return "en";
}

export const lang = signal<Lang>(typeof window === "undefined" ? "en" : initial());

export function setLang(l: Lang): void {
  forgetAskedLang();
  lang.value = l;
  document.documentElement.lang = l;
  try {
    localStorage.setItem("agora.lang", l);
  } catch {
    // no storage
  }
}

export function t(key: Key, vars: Record<string, string | number> = {}): string {
  const s: string = dicts[lang.value][key] ?? fr[key];
  return s.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? ""));
}

/** "dans 3 h", "in 2 d": coarse. */
export function duration(ms: number): string {
  const h = Math.max(0, ms) / 3_600_000;
  if (h < 1) return `${Math.max(1, Math.ceil(h * 60))} min`;
  if (h < 48) return t("hours", { n: Math.round(h) });
  return t("days", { n: Math.round(h / 24) });
}

export function when(ts: number): string {
  return new Date(ts).toLocaleString(lang.value === "fr" ? "fr-FR" : "en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

export function membersLabel(n: number): string {
  return n === 1 ? t("member1") : t("members", { n });
}

/** Choices of duration offered when making a poll or an action, in hours. */
export const CLOSE_HOURS = [1, 24, 72, 168, 720];
