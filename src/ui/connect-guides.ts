// Generated from docs/connect-your-assistant.md by scripts/gen-connect-guides.mjs. Do not edit by hand.

export type InlineRun =
  | { type: "text"; text: string }
  | { type: "bold"; text: string }
  | { type: "italic"; text: string }
  | { type: "code"; text: string };

export type ConnectClientGuide = {
  id: string;
  name: string;
  hint: string;
  kind: "steps" | "command";
  steps: InlineRun[][];
  command: string | null;
  note: InlineRun[] | null;
  vendorLabel: string;
  vendorUrl: string;
  extraLinks?: { label: string; url: string }[];
};

export type ConnectClientGroup = {
  title: string;
  clients: ConnectClientGuide[];
};

export type ConnectGuidesData = {
  checkedDate: string;
  groups: ConnectClientGroup[];
};

export const CONNECT_GUIDES: ConnectGuidesData = {
  "checkedDate": "1 December 2026",
  "groups": [
    {
      "title": "Personal agents",
      "clients": [
        {
          "id": "claude-duet",
          "name": "Claude Duet",
          "hint": "Uses your Claude connectors",
          "kind": "steps",
          "steps": [
            [
              {
                "type": "text",
                "text": "Add OpenBursar to Claude as a custom connector, using the Claude steps below."
              }
            ],
            [
              {
                "type": "text",
                "text": "Approve it on the consent page (step 3)."
              }
            ],
            [
              {
                "type": "text",
                "text": "Ask Duet a question about your money."
              }
            ]
          ],
          "command": null,
          "note": [
            {
              "type": "text",
              "text": "Duet is a research preview, by waitlist, for Pro, Max and Ultra plans in the US, India, Indonesia, Brazil and Japan. It isn't available on Enterprise plans yet."
            }
          ],
          "vendorLabel": "Anthropic's Duet guide",
          "vendorUrl": "https://support.claude.com/en/articles/17631495-get-started-with-claude-duet"
        },
        {
          "id": "dots-in-chatgpt",
          "name": "dots in ChatGPT",
          "hint": "Uses your ChatGPT plugins",
          "kind": "steps",
          "steps": [
            [
              {
                "type": "text",
                "text": "Add OpenBursar to ChatGPT as a custom MCP server on the web, using the ChatGPT steps below."
              }
            ],
            [
              {
                "type": "text",
                "text": "Approve it on the consent page (step 3)."
              }
            ],
            [
              {
                "type": "text",
                "text": "Ask your dot a question about your money."
              }
            ]
          ],
          "command": null,
          "note": [
            {
              "type": "text",
              "text": "Dots are available on Pro, rolling out to some Plus accounts, and on Business, Enterprise and Edu, for people 18 and over. They aren't available in the European Economic Area, Switzerland or the UK. Adding a custom MCP server has its own plan limits; see ChatGPT below."
            }
          ],
          "vendorLabel": "OpenAI's guide to dots",
          "vendorUrl": "https://help.openai.com/en/articles/20001530-getting-started-with-your-dot"
        },
        {
          "id": "muse",
          "name": "Muse",
          "hint": "Ask Muse to set up a custom connector",
          "kind": "steps",
          "steps": [
            [
              {
                "type": "text",
                "text": "Ask Muse: \"Set up a custom connector for "
              },
              {
                "type": "code",
                "text": "https://<your-site>/api/mcp"
              },
              {
                "type": "text",
                "text": "\", using your connector address from step 1."
              }
            ],
            [
              {
                "type": "text",
                "text": "Follow Muse's prompts. When OpenBursar's consent page opens, approve it (step 3)."
              }
            ],
            [
              {
                "type": "text",
                "text": "Ask Muse a question about your money."
              }
            ]
          ],
          "command": null,
          "note": [
            {
              "type": "text",
              "text": "Muse keeps a custom connector's details in its Secure Credentials Store. Meta doesn't review custom connectors. What Muse reads from OpenBursar is processed on Meta's servers under your Meta account's settings."
            }
          ],
          "vendorLabel": "Meta's guide to Muse connectors",
          "vendorUrl": "https://www.meta.com/help/superintelligence/1687253048996149/"
        }
      ]
    },
    {
      "title": "Claude and ChatGPT",
      "clients": [
        {
          "id": "claude",
          "name": "Claude",
          "hint": "Web and desktop app",
          "kind": "steps",
          "steps": [
            [
              {
                "type": "text",
                "text": "Open "
              },
              {
                "type": "bold",
                "text": "Customize > Connectors"
              },
              {
                "type": "text",
                "text": ", click "
              },
              {
                "type": "bold",
                "text": "+ Add"
              },
              {
                "type": "text",
                "text": ", then "
              },
              {
                "type": "bold",
                "text": "Add custom connector"
              },
              {
                "type": "text",
                "text": "."
              }
            ],
            [
              {
                "type": "text",
                "text": "Enter a name, for example \"My finances\", and paste your connector address."
              }
            ],
            [
              {
                "type": "text",
                "text": "Click "
              },
              {
                "type": "bold",
                "text": "Continue"
              },
              {
                "type": "text",
                "text": ". For authentication, choose to sign in. If you're asked which OAuth client to use, choose "
              },
              {
                "type": "bold",
                "text": "Register automatically"
              },
              {
                "type": "text",
                "text": ". "
              },
              {
                "type": "italic",
                "text": "(unverified with OpenBursar: the recommended \"published identity\" option needs a feature OpenBursar doesn't turn on yet.)"
              }
            ],
            [
              {
                "type": "text",
                "text": "Click "
              },
              {
                "type": "bold",
                "text": "Add"
              },
              {
                "type": "text",
                "text": "."
              }
            ],
            [
              {
                "type": "text",
                "text": "To use it in a chat, click "
              },
              {
                "type": "bold",
                "text": "+"
              },
              {
                "type": "text",
                "text": " at the lower left, open "
              },
              {
                "type": "bold",
                "text": "Connectors"
              },
              {
                "type": "text",
                "text": " and turn it on."
              }
            ]
          ],
          "command": null,
          "note": [
            {
              "type": "text",
              "text": "Available on all plans; the Free plan allows one custom connector. On Team and Enterprise plans, an owner adds it under "
            },
            {
              "type": "bold",
              "text": "Organization settings > Connectors"
            },
            {
              "type": "text",
              "text": " first, and members then click "
            },
            {
              "type": "bold",
              "text": "Connect"
            },
            {
              "type": "text",
              "text": "."
            }
          ],
          "vendorLabel": "Anthropic's guide",
          "vendorUrl": "https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp"
        },
        {
          "id": "chatgpt",
          "name": "ChatGPT",
          "hint": "Web, as a custom MCP server",
          "kind": "steps",
          "steps": [
            [
              {
                "type": "text",
                "text": "Go to "
              },
              {
                "type": "bold",
                "text": "Plugins"
              },
              {
                "type": "text",
                "text": ", select the plus button, then "
              },
              {
                "type": "bold",
                "text": "Add custom MCP server"
              },
              {
                "type": "text",
                "text": "."
              }
            ],
            [
              {
                "type": "text",
                "text": "Enter a name, and under "
              },
              {
                "type": "bold",
                "text": "Connection"
              },
              {
                "type": "text",
                "text": " paste your connector address."
              }
            ],
            [
              {
                "type": "text",
                "text": "Configure authentication to use OAuth "
              },
              {
                "type": "italic",
                "text": "(unverified: the guide doesn't name the option)"
              },
              {
                "type": "text",
                "text": ", tick "
              },
              {
                "type": "bold",
                "text": "I understand and want to continue"
              },
              {
                "type": "text",
                "text": ", and select "
              },
              {
                "type": "bold",
                "text": "Create as a plugin"
              },
              {
                "type": "text",
                "text": "."
              }
            ],
            [
              {
                "type": "text",
                "text": "Install the plugin, then start a new conversation."
              }
            ]
          ],
          "command": null,
          "note": [
            {
              "type": "text",
              "text": "OpenAI documents custom MCP servers only for "
            },
            {
              "type": "bold",
              "text": "Business, Enterprise and Edu"
            },
            {
              "type": "text",
              "text": " workspaces, on the web (not mobile). In Business workspaces only admins and owners can create the plugin. Pro accounts can connect custom MCP servers \"with read/fetch permissions\" only; whether that covers OpenBursar's tools is unverified. Plus and Free aren't mentioned."
            }
          ],
          "vendorLabel": "OpenAI's guide",
          "vendorUrl": "https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt"
        }
      ]
    },
    {
      "title": "Terminal agents",
      "clients": [
        {
          "id": "claude-code",
          "name": "Claude Code",
          "hint": "One command",
          "kind": "command",
          "steps": [],
          "command": "claude mcp add --transport http openbursar https://<your-site>/api/mcp",
          "note": [
            {
              "type": "text",
              "text": "Then run "
            },
            {
              "type": "code",
              "text": "/mcp"
            },
            {
              "type": "text",
              "text": " in a session and sign in when your browser opens. "
            },
            {
              "type": "italic",
              "text": "(unverified)"
            }
          ],
          "vendorLabel": "docs",
          "vendorUrl": "https://code.claude.com/docs/en/mcp"
        },
        {
          "id": "gemini-cli",
          "name": "Gemini CLI",
          "hint": "One command",
          "kind": "command",
          "steps": [],
          "command": "gemini mcp add --transport http openbursar https://<your-site>/api/mcp",
          "note": [
            {
              "type": "text",
              "text": "Then run "
            },
            {
              "type": "code",
              "text": "/mcp auth openbursar"
            },
            {
              "type": "text",
              "text": " and sign in when your browser opens. Sign-in needs a browser on the same machine; it doesn't work over SSH without one. Google replaced Gemini CLI with Antigravity CLI for unpaid-tier and Google One users on 18 June 2026. "
            },
            {
              "type": "italic",
              "text": "(The `gemini mcp add` command is unverified.)"
            }
          ],
          "vendorLabel": "docs",
          "vendorUrl": "https://geminicli.com/docs/tools/mcp-server/"
        }
      ]
    },
    {
      "title": "Other MCP clients",
      "clients": [
        {
          "id": "mistral",
          "name": "Mistral",
          "hint": "Custom MCP connector",
          "kind": "steps",
          "steps": [
            [
              {
                "type": "text",
                "text": "Open the "
              },
              {
                "type": "bold",
                "text": "Connectors"
              },
              {
                "type": "text",
                "text": " page, click "
              },
              {
                "type": "bold",
                "text": "+ Add Connector"
              },
              {
                "type": "text",
                "text": ", and switch to the "
              },
              {
                "type": "bold",
                "text": "Custom MCP Connector"
              },
              {
                "type": "text",
                "text": " tab."
              }
            ],
            [
              {
                "type": "text",
                "text": "Enter a "
              },
              {
                "type": "bold",
                "text": "Connector name"
              },
              {
                "type": "text",
                "text": " with no spaces or special characters, for example "
              },
              {
                "type": "code",
                "text": "openbursar"
              },
              {
                "type": "text",
                "text": ", and paste your connector address as the "
              },
              {
                "type": "bold",
                "text": "Server URL"
              },
              {
                "type": "text",
                "text": "."
              }
            ],
            [
              {
                "type": "text",
                "text": "Click "
              },
              {
                "type": "bold",
                "text": "Connect"
              },
              {
                "type": "text",
                "text": " and complete the sign-in."
              }
            ]
          ],
          "command": null,
          "note": [
            {
              "type": "text",
              "text": "Adding connectors is administrator-only. On Free, Pro and Student plans, the account owner is the administrator."
            }
          ],
          "vendorLabel": "Mistral's guide",
          "vendorUrl": "https://docs.mistral.ai/le-chat/knowledge-integrations/connectors/mcp-connectors"
        },
        {
          "id": "vs-code",
          "name": "VS Code",
          "hint": "MCP: Add Server",
          "kind": "steps",
          "steps": [
            [
              {
                "type": "text",
                "text": "In the Command Palette, run "
              },
              {
                "type": "bold",
                "text": "MCP: Add Server"
              },
              {
                "type": "text",
                "text": "."
              }
            ],
            [
              {
                "type": "text",
                "text": "Choose "
              },
              {
                "type": "bold",
                "text": "HTTP (HTTP or Server-Sent Events)"
              },
              {
                "type": "text",
                "text": ", enter your connector address, and enter a unique server ID such as "
              },
              {
                "type": "code",
                "text": "openbursar"
              },
              {
                "type": "text",
                "text": "."
              }
            ],
            [
              {
                "type": "text",
                "text": "Accept the server trust request, then complete the sign-in when asked. "
              },
              {
                "type": "italic",
                "text": "(sign-in unverified: the guide doesn't describe OAuth)"
              }
            ]
          ],
          "command": null,
          "note": [
            {
              "type": "text",
              "text": "On Copilot Business and Enterprise, the "
            },
            {
              "type": "bold",
              "text": "MCP servers in Copilot"
            },
            {
              "type": "text",
              "text": " policy is off by default; your organization must turn it on first. Copilot Free, Pro, Pro+ and Max aren't affected by it."
            }
          ],
          "vendorLabel": "docs",
          "vendorUrl": "https://code.visualstudio.com/docs/copilot/customization/mcp-servers"
        },
        {
          "id": "other-mcp",
          "name": "Goose, Zed and others",
          "hint": "Any client that supports remote MCP with sign-in",
          "kind": "steps",
          "steps": [
            [
              {
                "type": "bold",
                "text": "Goose:"
              },
              {
                "type": "text",
                "text": " "
              },
              {
                "type": "text",
                "text": "Run "
              },
              {
                "type": "code",
                "text": "goose configure"
              },
              {
                "type": "text",
                "text": ", choose "
              },
              {
                "type": "bold",
                "text": "Add Extension"
              },
              {
                "type": "text",
                "text": ", then "
              },
              {
                "type": "bold",
                "text": "Remote Extension (Streamable HTTP)"
              },
              {
                "type": "text",
                "text": ", and give it your connector address. In the desktop app, click "
              },
              {
                "type": "bold",
                "text": "Extensions"
              },
              {
                "type": "text",
                "text": " in the sidebar, then "
              },
              {
                "type": "bold",
                "text": "Add custom extension"
              },
              {
                "type": "text",
                "text": " "
              },
              {
                "type": "italic",
                "text": "(the fields for a remote server are unverified)"
              },
              {
                "type": "text",
                "text": "."
              }
            ],
            [
              {
                "type": "bold",
                "text": "Zed:"
              },
              {
                "type": "text",
                "text": " "
              },
              {
                "type": "text",
                "text": "Open "
              },
              {
                "type": "bold",
                "text": "Settings → AI → MCP Servers"
              },
              {
                "type": "text",
                "text": ", click "
              },
              {
                "type": "bold",
                "text": "Add Server"
              },
              {
                "type": "text",
                "text": ", choose "
              },
              {
                "type": "bold",
                "text": "Add Remote Server"
              },
              {
                "type": "text",
                "text": ", and enter your connector address. With no "
              },
              {
                "type": "code",
                "text": "Authorization"
              },
              {
                "type": "text",
                "text": " header configured, Zed starts the standard MCP sign-in for you."
              }
            ],
            [
              {
                "type": "text",
                "text": "Other MCP clients work the same way: add a remote (streamable HTTP) server with your connector address and let it sign in with OAuth."
              }
            ]
          ],
          "command": null,
          "note": null,
          "vendorLabel": "Goose docs",
          "vendorUrl": "https://goose-docs.ai/docs/getting-started/using-extensions",
          "extraLinks": [
            {
              "label": "Zed docs",
              "url": "https://zed.dev/docs/ai/mcp"
            }
          ]
        }
      ]
    }
  ]
};
