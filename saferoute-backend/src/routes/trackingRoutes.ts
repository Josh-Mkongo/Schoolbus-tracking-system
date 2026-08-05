import { Router } from "express";
import { authenticate, authorize } from "../middleware/auth";
import { getBusHistory, getBusLocation, getLiveBuses, getLiveDashboard } from "../controllers/trackingController";

const router = Router();

router.use(authenticate);

router.get("/live-buses", authorize("admin", "driver", "parent"), getLiveBuses);
router.get("/dashboard/live", authorize("admin"), getLiveDashboard);
router.get("/buses/:id/location", authorize("admin", "driver", "parent"), getBusLocation);
router.get("/buses/:id/history", authorize("admin", "driver", "parent"), getBusHistory);

export default router;
