import { changeScreen, gameState } from "../game.js";

const TUTORIAL_CHOICE_KEY = "imperivm.tutorial.choice.v1";

export function shouldOfferFirstVisitTutorial() {
    return !localStorage.getItem(TUTORIAL_CHOICE_KEY);
}

export function dismissFirstVisitTutorial() {
    localStorage.setItem(TUTORIAL_CHOICE_KEY, "later");
}

export function startTutorial() {
    localStorage.setItem(TUTORIAL_CHOICE_KEY, "started");
    gameState.tutorialMode = true;
    gameState.resumeSavedGame = false;
    gameState.selectedNationId = "rome";
    gameState.selectedMapId = "goldene-ebene";
    gameState.selectedOpponentCount = 1;
    gameState.onlineLobbyId = null;
    gameState.onlineInviteCode = null;
    gameState.onlineRole = null;
    gameState.onlineProfileId = null;
    gameState.onlinePlayers = [];
    gameState.onlineSeat = null;
    changeScreen("game");
}

export function finishTutorial() {
    gameState.tutorialMode = false;
    localStorage.setItem(TUTORIAL_CHOICE_KEY, "completed");
}
