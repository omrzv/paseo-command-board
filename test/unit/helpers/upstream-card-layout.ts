import { setLeanCardsForTests } from "../../../client/tasks/cards/lean-cards";
import { setOpenWaitingOnLoadForTests } from "../../../client/tasks/board/auto-open-flag";
import { resetBoardFilterForTest } from "../../../client/tasks/board-filter";

// This fork draws lean cards (the project letter leads, the timer joins the model pill's line). The upstream card
// tests describe the full layout, so every test file starts with it; the fork's own tests turn lean cards on.
setLeanCardsForTests(false);

// Nor do they expect a waiting card to open in the details when a board first draws.
setOpenWaitingOnLoadForTests(false);

// Nor do they expect linked subtasks off the lanes: the fork hides them by default (`board-filter.ts`, its own tests).
resetBoardFilterForTest({ hiddenProjects: [], showSpawned: true });
