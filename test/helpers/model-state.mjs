// What the model routes answer and a `model` event carries while the owner chose no tool and only the running one is listed.
export const modelEvent = (tool, model) => ({ choice: { tool: null }, tool, model })
export const modelState = (tool, model, models) =>
  ({ ...modelEvent(tool, model), models, tools: tool ? [{ tool, available: true, reason: null }] : [] })
