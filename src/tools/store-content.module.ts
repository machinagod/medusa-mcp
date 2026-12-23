import { defineContentReviewTools } from "../services/content-review";
import { defineProductDocumentTools } from "../services/product-documents";
import { defineProductDraftTools } from "../services/product-drafts";
import { defineProductImageTools } from "../services/product-images";
import { defineStoreActivityTools } from "../services/store-activity";
import type { ToolModule } from "./types";

/** Auto-discovered tool module for the store's own content screens. */
const storeContentModule: ToolModule = {
    name: "store-content",
    defineTools: ({ request }) => [
        ...defineContentReviewTools(request),
        ...defineProductDocumentTools(request),
        ...defineProductDraftTools(request),
        ...defineProductImageTools(request),
        ...defineStoreActivityTools(request)
    ]
};

export default storeContentModule;
