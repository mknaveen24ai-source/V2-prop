import { Module } from "@nestjs/common";
import { SupportConversationsService } from "./conversations/conversations.service.js";
import { SupportMessagesService } from "./messages/messages.service.js";
import { SupportTicketsService } from "./tickets/tickets.service.js";
import { SupportAssignmentsService } from "./assignments/assignments.service.js";
import { SupportClaimingService } from "./claiming/claiming.service.js";
import { SupportAgentsService } from "./agents/agents.service.js";
import { SupportTeamsService } from "./teams/teams.service.js";
import { SupportPresenceService } from "./presence/presence.service.js";
import { SupportInternalNotesService } from "./internal-notes/internal-notes.service.js";
import { SupportCannedRepliesService } from "./canned-replies/canned-replies.service.js";
import { SupportAttachmentsService } from "./attachments/attachments.service.js";
import { SupportRoutingService } from "./routing/routing.service.js";
import { SupportEscalationService } from "./escalation/escalation.service.js";
import { SupportSlaService } from "./sla/sla.service.js";
import { SupportAnalyticsService } from "./analytics/support-analytics.service.js";

@Module({
  providers: [
    SupportConversationsService,
    SupportMessagesService,
    SupportTicketsService,
    SupportAssignmentsService,
    SupportClaimingService,
    SupportAgentsService,
    SupportTeamsService,
    SupportPresenceService,
    SupportInternalNotesService,
    SupportCannedRepliesService,
    SupportAttachmentsService,
    SupportRoutingService,
    SupportEscalationService,
    SupportSlaService,
    SupportAnalyticsService,
  ],
  exports: [
    SupportConversationsService,
    SupportMessagesService,
    SupportTicketsService,
    SupportAssignmentsService,
    SupportClaimingService,
    SupportAgentsService,
    SupportTeamsService,
    SupportPresenceService,
    SupportInternalNotesService,
    SupportCannedRepliesService,
    SupportAttachmentsService,
    SupportRoutingService,
    SupportEscalationService,
    SupportSlaService,
    SupportAnalyticsService,
  ],
})
export class SupportModule {}
