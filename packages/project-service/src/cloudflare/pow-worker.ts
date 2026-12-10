// The proof-of-work Worker (`solveChallengeOffThread`): solves the challenge in `workerData` and
// posts the solution.
import { parentPort, workerData } from "node:worker_threads";
import { solveChallenge, type PowChallenge } from "./pow.js";

parentPort!.postMessage(solveChallenge(workerData as PowChallenge));
