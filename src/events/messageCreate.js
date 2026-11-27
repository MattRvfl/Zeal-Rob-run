import { trackTicketActivity } from "../services/ticketSystem.js";

export default {
  name: "messageCreate",
  once: false,
  async execute(message) {
    try {
      await trackTicketActivity(message);
    } catch (error) {
      console.error("[ticket] suivi activité impossible:", error.message);
    }
  },
};
