import {} from "hono";
import { CheckoutService } from "./checkout.js";
export class TestingService {
    checkoutService;
    constructor(checkoutService) {
        this.checkoutService = checkoutService;
    }
    shipOrder = async (c) => {
        const secret = c.req.header("Simulation-Secret");
        const expectedSecret = process.env.SIMULATION_SECRET || "super-secret-sim-key";
        if (secret !== expectedSecret) {
            return c.json({ detail: "Invalid Simulation Secret" }, 403);
        }
        const id = c.req.param("id");
        try {
            await this.checkoutService.shipOrder(id);
            return c.json({ status: "shipped" }, 200);
        }
        catch (e) {
            if (e.message === "Order not found") {
                return c.json({ detail: "Order not found" }, 404);
            }
            return c.json({ detail: e.message }, 500);
        }
    };
}
