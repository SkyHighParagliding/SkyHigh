import { Router } from "express";
import simulateRouter from "../planner/simulateRoute.js";
import plansRouter from "../planner/plansRoute.js";

// Flight planner: max-distance / planned-route simulation, saved + shared plans.
// wiki/future/flight-planner-plan.md
const router = Router();
router.use(simulateRouter);
router.use(plansRouter);
export default router;
