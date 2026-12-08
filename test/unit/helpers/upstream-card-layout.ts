import { setLeanCardsForTests } from "../../../client/tasks/cards/lean-cards";

// This fork draws lean cards (the project letter leads, the timer joins the model pill's line). The upstream card
// tests describe the full layout, so every test file starts with it; the fork's own tests turn lean cards on.
setLeanCardsForTests(false);
