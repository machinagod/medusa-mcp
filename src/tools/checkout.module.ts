import { defineCheckoutTools } from "../services/checkout";
import type { ToolModule } from "./types";

/** Auto-discovered tool module for the shop's checkout settings. */
const checkoutModule: ToolModule = {
    name: "checkout",
    defineTools: ({ request }) => defineCheckoutTools(request)
};

export default checkoutModule;
