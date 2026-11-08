import { runServerEffects } from "@/actions/serverEffects";
import { configureServerEffectRunner } from "@/session-sync/materializer";

configureServerEffectRunner(runServerEffects);
