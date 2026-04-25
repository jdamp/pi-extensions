import OpenAI from "openai";
import fs from "fs";
import { ExtensionAPI } from "@mariozechner/pi-coding-agent";
import { StringEnum } from "@mariozechner/pi-ai";
import { Type } from "@sinclair/typebox";


const client = new OpenAI();

interface ImageGenerationOptions {
  prompt: string;
  size?: "1024x1024" | "1024x1536" | "1536x1024" | "auto";
  quality?: "low" | "medium" | "high" | "auto";
}

async function generateImage({ prompt, size, quality }: ImageGenerationOptions) {
  const tool: OpenAI.Responses.Tool = {
    type: "image_generation",
    ...(size && { size }),
    ...(quality && { quality }),
  };

  const response = await client.responses.create({
    model: "gpt-5.4-mini",
    input: prompt,
    tools: [tool],
  });

  return response.output
    .filter((output) => output.type === "image_generation_call")
    .map((output) => output.result)
    .find((result) => result != null) ?? null;
}


export default function imageGen(pi: ExtensionAPI) {
  pi.registerTool({
    name: "generate_image",
    label: "Generate Image",
    description: "Generate an image using the OpenAI image generation API.",
    parameters: Type.Object({
      prompt: Type.String({ description: "Image generation prompt" }),
      outputPath: Type.String({ description: "File path where the generated image will be saved (e.g. /tmp/image.png)" }),
      size: Type.Optional(StringEnum(["1024x1024", "1024x1536", "1536x1024", "auto"], { description: "Image size" })),
      quality: Type.Optional(StringEnum(["low", "medium", "high", "auto"], { description: "Image quality" })),
    
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
      const imageBase64 = await generateImage({
        prompt: params.prompt,
        size: params.size as ImageGenerationOptions["size"],
        quality: params.quality as ImageGenerationOptions["quality"],
      });

      if (!imageBase64) {
        return {
          content: [{ type: "text", text: "Image generation returned no data." }],
          details: { ok: false },
          isError: true,
        };
      }

      fs.writeFileSync(params.outputPath, Buffer.from(imageBase64, "base64"));

      return {
        content: [{ type: "image", data: imageBase64, mimeType: "image/png" }],
        details: { ok: true, outputPath: params.outputPath },
      };
    },
  });
}