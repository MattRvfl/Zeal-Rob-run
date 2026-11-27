import {
  ChannelType,
  SlashCommandBuilder,
} from "discord.js";
import { executeTicketCommand } from "../services/ticketSystem.js";

const command = new SlashCommandBuilder()
  .setName("ticket")
  .setDescription("Configure et gère le système de tickets")
  .setDefaultMemberPermissions(null);

const config = command.addSubcommandGroup((group) => group
  .setName("config")
  .setDescription("Configure le fonctionnement général des tickets")
  .addSubcommand((sub) => sub.setName("role-ajouter").setDescription("Ajoute un rôle au support")
    .addRoleOption((option) => option.setName("role").setDescription("Rôle de support").setRequired(true)))
  .addSubcommand((sub) => sub.setName("role-retirer").setDescription("Retire un rôle du support")
    .addRoleOption((option) => option.setName("role").setDescription("Rôle de support").setRequired(true)))
  .addSubcommand((sub) => sub.setName("role-limite-ajouter").setDescription("Exempte un rôle des limites de tickets")
    .addRoleOption((option) => option.setName("role").setDescription("Rôle exempté des limites").setRequired(true)))
  .addSubcommand((sub) => sub.setName("role-limite-retirer").setDescription("Retire une exemption de limite")
    .addRoleOption((option) => option.setName("role").setDescription("Rôle à retirer").setRequired(true)))
  .addSubcommand((sub) => sub.setName("categorie-ouverte").setDescription("Choisit la catégorie des tickets ouverts")
    .addChannelOption((option) => option.setName("categorie").setDescription("Catégorie Discord").addChannelTypes(ChannelType.GuildCategory).setRequired(true)))
  .addSubcommand((sub) => sub.setName("categorie-fermee").setDescription("Choisit la catégorie des tickets fermés")
    .addChannelOption((option) => option.setName("categorie").setDescription("Catégorie Discord").addChannelTypes(ChannelType.GuildCategory).setRequired(true)))
  .addSubcommand((sub) => sub.setName("journal").setDescription("Choisit le salon de journalisation")
    .addChannelOption((option) => option.setName("salon").setDescription("Salon des actions ticket").addChannelTypes(ChannelType.GuildText).setRequired(true)))
  .addSubcommand((sub) => sub.setName("transcriptions").setDescription("Choisit le salon des transcriptions")
    .addChannelOption((option) => option.setName("salon").setDescription("Salon des fichiers HTML").addChannelTypes(ChannelType.GuildText).setRequired(true)))
  .addSubcommand((sub) => sub.setName("limite-membre").setDescription("Nombre maximal de tickets ouverts par membre")
    .addIntegerOption((option) => option.setName("nombre").setDescription("Limite de 1 à 25").setMinValue(1).setMaxValue(25).setRequired(true)))
  .addSubcommand((sub) => sub.setName("limite-serveur").setDescription("Nombre maximal de tickets ouverts sur le serveur")
    .addIntegerOption((option) => option.setName("nombre").setDescription("Limite de 1 à 500").setMinValue(1).setMaxValue(500).setRequired(true)))
  .addSubcommand((sub) => sub.setName("fermeture-auto").setDescription("Ferme les tickets inactifs (0 désactive)")
    .addIntegerOption((option) => option.setName("minutes").setDescription("Délai entre 0 et 10080 minutes").setMinValue(0).setMaxValue(10080).setRequired(true)))
  .addSubcommand((sub) => sub.setName("transcription-auto").setDescription("Envoie une transcription à la fermeture")
    .addBooleanOption((option) => option.setName("active").setDescription("Activer ou désactiver").setRequired(true)))
  .addSubcommand((sub) => sub.setName("dm-ouverture").setDescription("Envoie un DM à l’ouverture d’un ticket")
    .addBooleanOption((option) => option.setName("active").setDescription("Activer ou désactiver").setRequired(true)))
  .addSubcommand((sub) => sub.setName("dm-fermeture").setDescription("Envoie un DM à la fermeture d’un ticket")
    .addBooleanOption((option) => option.setName("active").setDescription("Activer ou désactiver").setRequired(true)))
  .addSubcommand((sub) => sub.setName("confirmation-fermeture").setDescription("Demande une confirmation avant de fermer")
    .addBooleanOption((option) => option.setName("active").setDescription("Activer ou désactiver").setRequired(true)))
  .addSubcommand((sub) => sub.setName("epingler-message").setDescription("Épingle le message principal dans chaque nouveau ticket")
    .addBooleanOption((option) => option.setName("active").setDescription("Activer ou désactiver").setRequired(true)))
  .addSubcommand((sub) => sub.setName("sauvegarder").setDescription("Télécharge la sauvegarde des réglages et panneaux"))
  .addSubcommand((sub) => sub.setName("restaurer").setDescription("Restaure une sauvegarde JSON")
    .addAttachmentOption((option) => option.setName("fichier").setDescription("Sauvegarde JSON issue de /ticket config sauvegarder").setRequired(true)))
  .addSubcommand((sub) => sub.setName("parametres").setDescription("Affiche la configuration actuelle des tickets")));

const panel = command.addSubcommandGroup((group) => group
  .setName("panneau")
  .setDescription("Crée et configure les panneaux d’ouverture")
  .addSubcommand((sub) => sub.setName("creer").setDescription("Crée un panneau")
    .addStringOption((option) => option.setName("nom").setDescription("Nom interne du panneau").setMaxLength(50).setRequired(true)))
  .addSubcommand((sub) => sub.setName("liste").setDescription("Liste les panneaux et leurs identifiants"))
  .addSubcommand((sub) => sub.setName("modifier").setDescription("Modifie le contenu et le style d’un panneau")
    .addStringOption((option) => option.setName("panneau").setDescription("Identifiant du panneau").setRequired(true))
    .addStringOption((option) => option.setName("titre").setDescription("Titre de l’embed").setMaxLength(256))
    .addStringOption((option) => option.setName("description").setDescription("Texte de l’embed").setMaxLength(4000))
    .addStringOption((option) => option.setName("bouton").setDescription("Texte du bouton").setMaxLength(80))
    .addStringOption((option) => option.setName("emoji").setDescription("Emoji du bouton").setMaxLength(50))
    .addIntegerOption((option) => option.setName("couleur").setDescription("Couleur hexadécimale décimale, par ex. 5793266").setMinValue(0).setMaxValue(16777215))
    .addStringOption((option) => option.setName("style").setDescription("Couleur du bouton")
      .addChoices({ name: "Bleu", value: "bleu" }, { name: "Vert", value: "vert" }, { name: "Rouge", value: "rouge" }, { name: "Gris", value: "gris" })))
  .addSubcommand((sub) => sub.setName("envoyer").setDescription("Publie le panneau dans un salon")
    .addStringOption((option) => option.setName("panneau").setDescription("Identifiant du panneau").setRequired(true))
    .addChannelOption((option) => option.setName("salon").setDescription("Salon où publier le panneau").addChannelTypes(ChannelType.GuildText).setRequired(true)))
  .addSubcommand((sub) => sub.setName("categorie").setDescription("Choisit une catégorie pour ce panneau")
    .addStringOption((option) => option.setName("panneau").setDescription("Identifiant du panneau").setRequired(true))
    .addChannelOption((option) => option.setName("categorie").setDescription("Catégorie de tickets").addChannelTypes(ChannelType.GuildCategory).setRequired(true)))
  .addSubcommand((sub) => sub.setName("choix-ajouter").setDescription("Ajoute un choix au menu déroulant du panneau")
    .addStringOption((option) => option.setName("panneau").setDescription("Identifiant du panneau").setRequired(true))
    .addStringOption((option) => option.setName("libelle").setDescription("Nom du type de demande").setMaxLength(100).setRequired(true))
    .addStringOption((option) => option.setName("description").setDescription("Courte description du choix").setMaxLength(100))
    .addStringOption((option) => option.setName("emoji").setDescription("Emoji facultatif").setMaxLength(50)))
  .addSubcommand((sub) => sub.setName("choix-retirer").setDescription("Retire un choix du menu déroulant")
    .addStringOption((option) => option.setName("panneau").setDescription("Identifiant du panneau").setRequired(true))
    .addIntegerOption((option) => option.setName("numero").setDescription("Numéro affiché par /ticket panneau choix").setMinValue(1).setMaxValue(25).setRequired(true)))
  .addSubcommand((sub) => sub.setName("choix").setDescription("Affiche les choix du menu déroulant")
    .addStringOption((option) => option.setName("panneau").setDescription("Identifiant du panneau").setRequired(true)))
  .addSubcommand((sub) => sub.setName("supprimer").setDescription("Supprime un panneau de la configuration")
    .addStringOption((option) => option.setName("panneau").setDescription("Identifiant du panneau").setRequired(true)))
  .addSubcommand((sub) => sub.setName("question-ajouter").setDescription("Ajoute une question au formulaire (5 maximum)")
    .addStringOption((option) => option.setName("panneau").setDescription("Identifiant du panneau").setRequired(true))
    .addStringOption((option) => option.setName("question").setDescription("Question du formulaire").setMaxLength(45).setRequired(true))
    .addBooleanOption((option) => option.setName("obligatoire").setDescription("La réponse est obligatoire ?").setRequired(true))
    .addBooleanOption((option) => option.setName("paragraphe").setDescription("Autoriser une réponse longue ?").setRequired(true)))
  .addSubcommand((sub) => sub.setName("question-retirer").setDescription("Retire une question du formulaire")
    .addStringOption((option) => option.setName("panneau").setDescription("Identifiant du panneau").setRequired(true))
    .addIntegerOption((option) => option.setName("numero").setDescription("Numéro de la question").setMinValue(1).setMaxValue(5).setRequired(true)))
  .addSubcommand((sub) => sub.setName("questions").setDescription("Affiche les questions d’un formulaire")
    .addStringOption((option) => option.setName("panneau").setDescription("Identifiant du panneau").setRequired(true))));

command.addSubcommandGroup((group) => group
  .setName("action")
  .setDescription("Gère le ticket du salon actuel")
  .addSubcommand((sub) => sub.setName("fermer").setDescription("Ferme le ticket actuel"))
  .addSubcommand((sub) => sub.setName("rouvrir").setDescription("Rouvre le ticket actuel"))
  .addSubcommand((sub) => sub.setName("supprimer").setDescription("Supprime le ticket après confirmation"))
  .addSubcommand((sub) => sub.setName("transcription").setDescription("Génère un fichier HTML des messages"))
  .addSubcommand((sub) => sub.setName("prendre").setDescription("Attribue ce ticket à toi"))
  .addSubcommand((sub) => sub.setName("liberer").setDescription("Retire l’attribution de ce ticket"))
  .addSubcommand((sub) => sub.setName("ajouter-membre").setDescription("Donne accès au ticket à un membre")
    .addUserOption((option) => option.setName("membre").setDescription("Membre à ajouter").setRequired(true)))
  .addSubcommand((sub) => sub.setName("retirer-membre").setDescription("Retire l’accès au ticket d’un membre")
    .addUserOption((option) => option.setName("membre").setDescription("Membre à retirer").setRequired(true)))
  .addSubcommand((sub) => sub.setName("renommer").setDescription("Renomme le salon ticket")
    .addStringOption((option) => option.setName("nom").setDescription("Nouveau nom du salon").setMaxLength(90).setRequired(true)))
  .addSubcommand((sub) => sub.setName("transferer").setDescription("Transfère le ticket vers un autre panneau/catégorie")
    .addStringOption((option) => option.setName("panneau").setDescription("Identifiant du panneau cible").setRequired(true)))
  .addSubcommand((sub) => sub.setName("stats").setDescription("Affiche les statistiques des tickets")));

command.addSubcommandGroup((group) => group
  .setName("macro")
  .setDescription("Configure et utilise les réponses rapides du support")
  .addSubcommand((sub) => sub.setName("creer").setDescription("Crée ou remplace une réponse rapide")
    .addStringOption((option) => option.setName("nom").setDescription("Nom court de la réponse").setMaxLength(32).setRequired(true))
    .addStringOption((option) => option.setName("texte").setDescription("Message à envoyer (variables {user}, {ticket}, {channel})").setMaxLength(1900).setRequired(true)))
  .addSubcommand((sub) => sub.setName("supprimer").setDescription("Supprime une réponse rapide")
    .addStringOption((option) => option.setName("nom").setDescription("Nom de la réponse").setRequired(true)))
  .addSubcommand((sub) => sub.setName("liste").setDescription("Liste les réponses rapides"))
  .addSubcommand((sub) => sub.setName("utiliser").setDescription("Envoie une réponse rapide dans le ticket actuel")
    .addStringOption((option) => option.setName("nom").setDescription("Nom de la réponse").setRequired(true))));

export default {
  data: command,
  async execute(interaction) {
    await executeTicketCommand(interaction);
  },
};
