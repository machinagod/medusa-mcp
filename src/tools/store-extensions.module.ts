import { defineStoreExtensionTools } from "../services/store-extensions";
import type { ToolModule } from "./types";

/** Auto-discovered tool module for the store's own admin routes. */
const storeExtensionsModule: ToolModule = {
    name: "store-extensions",
    defineTools: (ctx) => defineStoreExtensionTools(ctx.request)
};

export default storeExtensionsModule;
