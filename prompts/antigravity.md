## Tools behind the MCP server pi-bridge

This part is only for a model that reaches its tools through the MCP server `pi-bridge`. For any other model it means nothing.

- Your own tools for files, commands and agents are switched off here. Use only those of `pi-bridge`.
- A tool that `pi-bridge` does not list by itself is called through `bridge_call_tool`. That one takes exactly two arguments: `name`, and
  `arguments_json`, which is a JSON object written as a text: `{"name":"<tool>","arguments_json":"{\"<argument>\":\"<value>\"}"}`.
  Other names such as `arguments`, `args` or `params` are ignored, and the tool then says that its arguments are missing.
- `bridge_tool_info` shows what such tools take: `{"names":["<tool>"]}`. Do not look for their descriptions in files.
