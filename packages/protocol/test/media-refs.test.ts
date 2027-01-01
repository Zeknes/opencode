import { describe, expect, test } from "bun:test"
import { OpenApi } from "effect/http-api"
import { ClientApi } from "../src/client.js"
import { liftParameterDescriptions } from "../script/openapi-parameters.js"
import { stabilizeOpenApi } from "../script/openapi-stabilize.js"

type JsonSchema = Record<string, unknown>

const document = liftParameterDescriptions(stabilizeOpenApi(OpenApi.fromApi(ClientApi))) as {
  paths: Record<string, Record<string, { responses?: Record<string, { content?: Record<string, { schema?: JsonSchema }> }> }>>
  components: { schemas: Record<string, JsonSchema> }
}

const schemas = document.components.schemas

function resolve(schema: JsonSchema): JsonSchema {
  if (typeof schema.$ref === "string" && schema.$ref.startsWith("#/components/schemas/")) {
    const name = schema.$ref.slice("#/components/schemas/".length)
    const target = schemas[name]
    if (!target) throw new Error(`Missing schema component: ${name}`)
    return resolve(target)
  }
  return schema
}

function matches(schema: JsonSchema, value: unknown): boolean {
  const s = resolve(schema)
  if (Array.isArray(s.anyOf)) return s.anyOf.some((branch) => matches(branch as JsonSchema, value))
  if (Array.isArray(s.oneOf)) return s.oneOf.filter((branch) => matches(branch as JsonSchema, value)).length === 1
  if (Array.isArray(s.allOf)) return s.allOf.every((branch) => matches(branch as JsonSchema, value))
  if ("const" in s) return value === s.const
  if (Array.isArray(s.enum)) return s.enum.includes(value)
  if (s.type === "null") return value === null
  if (s.type === "boolean") return typeof value === "boolean"
  if (s.type === "string") {
    if (typeof value !== "string") return false
    if (typeof s.pattern === "string" && !new RegExp(s.pattern).test(value)) return false
    return true
  }
  if (s.type === "integer") return typeof value === "number" && Number.isInteger(value)
  if (s.type === "number") return typeof value === "number"
  if (s.type === "array") {
    if (!Array.isArray(value)) return false
    const itemSchema = s.items as JsonSchema | undefined
    return itemSchema ? value.every((item) => matches(itemSchema, item)) : true
  }
  if (s.type === "object" || s.properties) {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return false
    const record = value as Record<string, unknown>
    const required = (s.required as string[] | undefined) ?? []
    for (const key of required) {
      if (!(key in record)) return false
    }
    const properties = (s.properties as Record<string, JsonSchema> | undefined) ?? {}
    for (const [key, propValue] of Object.entries(record)) {
      if (key in properties) {
        if (!matches(properties[key]!, propValue)) return false
      } else if (s.additionalProperties === false) {
        return false
      } else if (typeof s.additionalProperties === "object" && s.additionalProperties !== null) {
        if (!matches(s.additionalProperties as JsonSchema, propValue)) return false
      }
    }
    return true
  }
  return true
}

const inlineFile = {
  data: "iVBORw0KGgo=",
  mime: "image/png",
  source: { type: "inline" },
  name: "shot.png",
}

const mediaFile = {
  uri: `media:${"a".repeat(64)}`,
  mime: "image/png",
  source: { type: "inline" },
  name: "shot.png",
  bytes: 68,
}

const userMessage = (files: unknown[]) => ({
  id: "msg_1",
  type: "user",
  text: "See attached",
  files,
  time: { created: 100 },
})

const inboxUser = (files: unknown[]) => ({
  id: "msg_1",
  sessionID: "ses_1",
  time: { created: 100 },
  type: "user",
  delivery: "steer",
  payload: {
    text: "See attached",
    files,
  },
})

function response200(route: string): JsonSchema {
  const schema = document.paths[route]?.get?.responses?.["200"]?.content?.["application/json"]?.schema
  if (!schema) throw new Error(`Missing 200 JSON schema for GET ${route}`)
  return schema
}

describe("OpenAPI experimental-media-uri response schemas", () => {
  test("session.inbox.list accepts inline files, media: refs, and mixed attachments via anyOf", () => {
    const schema = response200("/api/session/{sessionID}/inbox")
    expect(Array.isArray(schema.anyOf)).toBe(true)
    expect(schema.oneOf).toBeUndefined()
    expect(matches(schema, { data: [inboxUser([inlineFile])] })).toBe(true)
    expect(matches(schema, { data: [inboxUser([mediaFile])] })).toBe(true)
    expect(matches(schema, { data: [inboxUser([inlineFile, mediaFile])] })).toBe(true)
  })

  test("session.message.list accepts inline files, media: refs, and mixed attachments via anyOf", () => {
    const schema = response200("/api/session/{sessionID}/message")
    expect(Array.isArray(schema.anyOf)).toBe(true)
    expect(schema.oneOf).toBeUndefined()
    expect(matches(schema, { data: [userMessage([inlineFile])], cursor: {} })).toBe(true)
    expect(matches(schema, { data: [userMessage([mediaFile])], cursor: {} })).toBe(true)
    expect(matches(schema, { data: [userMessage([inlineFile, mediaFile])], cursor: {} })).toBe(true)
  })

  test("session.message.get accepts inline files, media: refs, and mixed attachments via anyOf", () => {
    const schema = response200("/api/session/{sessionID}/message/{messageID}")
    expect(Array.isArray(schema.anyOf)).toBe(true)
    expect(schema.oneOf).toBeUndefined()
    expect(matches(schema, { data: userMessage([inlineFile]) })).toBe(true)
    expect(matches(schema, { data: userMessage([mediaFile]) })).toBe(true)
    expect(matches(schema, { data: userMessage([inlineFile, mediaFile]) })).toBe(true)
  })

  test("Prompt.FileAttachment still requires inline data", () => {
    expect(schemas["Prompt.FileAttachment"]).toBeDefined()
    expect(schemas["Prompt.MediaFileAttachment"]).toBeDefined()
    expect(matches(schemas["Prompt.FileAttachment"]!, inlineFile)).toBe(true)
    expect(matches(schemas["Prompt.FileAttachment"]!, mediaFile)).toBe(false)
  })
})
