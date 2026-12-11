import { Rpc } from "@opencode/plugin/rpc";

// Legacy 4-method RPC contract preserved unchanged for external consumers and contract tests.
export const rpc = {
  id: "local-model-info",
  methods: {
    catalog: {
      input: {
        type: "object",
        properties: { refresh: { type: "boolean" }, catalogOnly: { type: "boolean" } },
        additionalProperties: false,
      },
      output: { type: "object" },
    },
    analysis: {
      input: {
        type: "object",
        properties: { refresh: { type: "boolean" }, pro: { type: "boolean" }, catalogOnly: { type: "boolean" } },
        additionalProperties: false,
      },
      output: { type: "object" },
    },
    connectAnalysis: {
      input: {
        type: "object",
        properties: { key: { type: "string", maxLength: 1024 } },
        required: ["key"],
        additionalProperties: false,
      },
      output: { type: "object" },
    },
    generateText: {
      input: {
        type: "object",
        properties: {
          prompt: { type: "string", maxLength: 8192 },
          model: {
            type: "object",
            properties: {
              providerID: { type: "string" },
              id: { type: "string" },
              variant: { type: "string" },
            },
            required: ["providerID", "id"],
            additionalProperties: false,
          },
        },
        required: ["prompt", "model"],
        additionalProperties: false,
      },
      output: { type: "object" },
    },
  },
  events: {},
} as const;

// Note: OpenCode rejects JSON Schema `pattern` on RPC inputs ("patterns is set to error").
// String format validation happens inside the server handlers.
export const StudioRpc = Rpc.define({
  id: "local-model-info",
  methods: {
    catalog: rpc.methods.catalog,
    analysis: rpc.methods.analysis,
    connectAnalysis: rpc.methods.connectAnalysis,
    generateText: rpc.methods.generateText,
    modelEndpointSet: {
      input: {
        type: "object",
        properties: {
          providerID: { type: "string", minLength: 1, maxLength: 128 },
          modelID: { type: "string", minLength: 1, maxLength: 1024 },
          mode: { type: "string", enum: ["auto", "provider-default", "responses", "chat-completions"] },
        },
        required: ["providerID", "modelID", "mode"],
        additionalProperties: false,
      },
      output: { type: "object" },
    },
    providersList: {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: { type: "object" },
    },
    providerTest: {
      input: {
        type: "object",
        properties: {
          providerID: { type: "string", maxLength: 128 },
          baseURL: { type: "string", minLength: 1, maxLength: 2048 },
          apiKey: { type: "string", maxLength: 8192 },
        },
        required: ["baseURL"],
        additionalProperties: false,
      },
      output: { type: "object" },
    },
    providerSave: {
      input: {
        type: "object",
        properties: {
          providerID: { type: "string", minLength: 1, maxLength: 128 },
          baseURL: { type: "string", minLength: 1, maxLength: 2048 },
          name: { type: "string", maxLength: 256 },
          apiKey: { type: "string", maxLength: 8192 },
          scope: { type: "string", enum: ["global", "project"] },
          overwrite: { type: "boolean" },
          discover: { type: "boolean" },
        },
        required: ["providerID", "baseURL"],
        additionalProperties: false,
      },
      output: { type: "object" },
    },
    providerRemove: {
      input: {
        type: "object",
        properties: {
          providerID: { type: "string", minLength: 1, maxLength: 128 },
          scope: { type: "string", enum: ["global", "project"] },
        },
        required: ["providerID"],
        additionalProperties: false,
      },
      output: { type: "object" },
    },
    providerRefresh: {
      input: {
        type: "object",
        properties: {
          providerID: { type: "string", minLength: 1, maxLength: 128 },
          clearCache: { type: "boolean" },
        },
        additionalProperties: false,
      },
      output: { type: "object" },
    },
    verificationList: {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: { type: "object" },
    },
    verificationSave: {
      input: {
        type: "object",
        properties: {
          ref: { type: "string", minLength: 1, maxLength: 512 },
          entry: { type: "object" },
        },
        required: ["ref", "entry"],
        additionalProperties: false,
      },
      output: { type: "object" },
    },
    verificationImport: {
      input: {
        type: "object",
        properties: {
          records: { type: "object" },
        },
        required: ["records"],
        additionalProperties: false,
      },
      output: { type: "object" },
    },
    verificationClear: {
      input: {
        type: "object",
        properties: {
          ref: { type: "string", maxLength: 512 },
        },
        additionalProperties: false,
      },
      output: { type: "object" },
    },
    styleBankList: {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: { type: "object" },
    },
    styleBankEnroll: {
      input: {
        type: "object",
        properties: {
          id: { type: "string", minLength: 1, maxLength: 256 },
          displayName: { type: "string", maxLength: 256 },
          family: { type: "string", maxLength: 64 },
          providerSource: { type: "string", maxLength: 128 },
          vector: { type: "array", items: { type: "number" } },
          signals: { type: "object" },
        },
        required: ["id", "providerSource", "vector"],
        additionalProperties: false,
      },
      output: { type: "object" },
    },
    styleBankRemove: {
      input: {
        type: "object",
        properties: {
          id: { type: "string", minLength: 1, maxLength: 256 },
        },
        required: ["id"],
        additionalProperties: false,
      },
      output: { type: "object" },
    },
    settingsGet: {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: { type: "object" },
    },
    settingsUpdate: {
      input: {
        type: "object",
        properties: {
          aaUsePro: { type: "boolean" },
          autoVerifyFree: { type: "boolean" },
          autoVerifyConcurrency: { type: "number" },
          autoVerifyStaleDays: { type: "number" },
          autoVerifyAllowConfigZero: { type: "boolean" },
          universalReasoningEfforts: { type: "boolean" },
          defaultProviderScope: { type: "string", enum: ["global", "project"] },
          displayStyle: { type: "string", enum: ["slug", "name"] },
          providerDiscoverOverrides: { type: "object" },
        },
        additionalProperties: false,
      },
      output: { type: "object" },
    },
  },
  events: {
    modelEndpointUpdated: {
      schema: {
        type: "object",
        properties: { providerID: { type: "string" }, modelID: { type: "string" } },
        required: ["providerID", "modelID"],
        additionalProperties: false,
      },
    },
    catalogUpdated: {
      schema: {
        type: "object",
        properties: {
          updatedAt: { type: "string" },
          modelCount: { type: "number" },
        },
        required: ["updatedAt", "modelCount"],
        additionalProperties: false,
      },
    },
    providersUpdated: {
      schema: {
        type: "object",
        properties: {
          updatedAt: { type: "string" },
        },
        required: ["updatedAt"],
        additionalProperties: false,
      },
    },
    verificationUpdated: {
      schema: {
        type: "object",
        properties: {
          ref: { type: "string" },
          checkedAt: { type: "number" },
        },
        required: ["ref", "checkedAt"],
        additionalProperties: false,
      },
    },
    settingsUpdated: {
      schema: {
        type: "object",
        properties: {
          updatedAt: { type: "string" },
        },
        required: ["updatedAt"],
        additionalProperties: false,
      },
    },
  },
});
