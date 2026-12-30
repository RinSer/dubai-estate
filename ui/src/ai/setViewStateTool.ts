import type { ToolDefinition } from "@tensorpass/aiconnect";

export const SET_VIEW_STATE: ToolDefinition = {
  "name": "set_view_state",
  "description": "Reconfigure the user interface to illustrate your answer. Send only the fields you want to change — everything else is left alone.\n\nUse this when showing beats telling: after ranking areas, plot them; after finding a project, filter the table to it; when the question is geographic, switch to the map. Do not call it for a question that is fully answered in one sentence, and do not call it more than once for the same answer.\n\nThe user sees the change immediately and can undo it in one click, so prefer being helpful over being cautious — but never use it to hide an inconvenient result.",
  "inputSchema": {
    "type": "object",
    "properties": {
      "view": {
        "type": "string",
        "enum": [
          "listing",
          "dashboard",
          "map"
        ],
        "description": "Which view to show."
      },
      "listing": {
        "type": "object",
        "description": "Table view configuration.",
        "properties": {
          "entity": {
            "type": "string",
            "enum": [
              "transactions",
              "rents",
              "buildings",
              "projects",
              "areas"
            ]
          },
          "filters": {
            "type": "object",
            "description": "Filter values, using the REST API's own parameter names (area_id, project_id, date_from, date_to, usage, txn_group, price_min, price_max, q, ...). Transactions and rents REQUIRE at least one of their scoping filters or the request is rejected: transactions need one of area_id/building_id/date_from/project_id; rents need one of area_id/project_id/start_date_from.",
            "additionalProperties": true
          },
          "columns": {
            "type": "array",
            "items": {
              "type": "string"
            },
            "description": "Visible column ids, in order. Omit to keep the current set."
          },
          "sort": {
            "type": [
              "object",
              "null"
            ],
            "properties": {
              "column": {
                "type": "string"
              },
              "desc": {
                "type": "boolean"
              }
            },
            "required": [
              "column",
              "desc"
            ],
            "additionalProperties": false
          },
          "limit": {
            "type": "integer",
            "minimum": 1,
            "maximum": 500
          },
          "offset": {
            "type": "integer",
            "minimum": 0
          }
        },
        "additionalProperties": false
      },
      "dashboard": {
        "type": "object",
        "description": "Trend and comparison chart configuration.",
        "properties": {
          "entityType": {
            "type": "string",
            "enum": [
              "area",
              "project"
            ]
          },
          "entityIds": {
            "type": "array",
            "items": {
              "type": "integer"
            },
            "description": "Numeric ids to plot, one series each. Resolve names to ids with the find_entity tool first — never guess an id."
          },
          "metric": {
            "type": "string",
            "enum": [
              "sale_median_price_m2",
              "rent_median_annual_m2",
              "gross_yield_pct",
              "sale_cnt",
              "rent_cnt"
            ]
          },
          "transform": {
            "type": "string",
            "enum": [
              "level",
              "mom_pct",
              "yoy_pct"
            ]
          },
          "monthFrom": {
            "type": [
              "string",
              "null"
            ],
            "description": "YYYY-MM-DD"
          },
          "monthTo": {
            "type": [
              "string",
              "null"
            ],
            "description": "YYYY-MM-DD"
          },
          "usage": {
            "type": [
              "string",
              "null"
            ]
          },
          "minSample": {
            "type": [
              "integer",
              "null"
            ],
            "minimum": 0
          },
          "includeFuture": {
            "type": "boolean"
          }
        },
        "additionalProperties": false
      },
      "map": {
        "type": "object",
        "description": "Map configuration.",
        "properties": {
          "granularity": {
            "type": "string",
            "enum": [
              "areas",
              "projects",
              "buildings"
            ]
          },
          "semantics": {
            "type": "string",
            "enum": [
              "sales",
              "rents",
              "yield"
            ]
          },
          "encoding": {
            "type": "string",
            "enum": [
              "color",
              "height"
            ],
            "description": "'color' is a flat choropleth; 'height' extrudes every area, project and building as a 3D bar (including areas/projects with no real boundary — they get a synthesized footprint bar rather than staying flat), sized and coloured by the current semantics metric."
          },
          "monthFrom": {
            "type": [
              "string",
              "null"
            ]
          },
          "monthTo": {
            "type": [
              "string",
              "null"
            ]
          },
          "usage": {
            "type": [
              "string",
              "null"
            ]
          },
          "minSample": {
            "type": [
              "integer",
              "null"
            ],
            "minimum": 0
          },
          "selectedAreaId": {
            "type": [
              "integer",
              "null"
            ],
            "description": "Opens that area's detail panel. Clears selectedProjectId/selectedBuildingId — only one entity's panel is ever open."
          },
          "selectedProjectId": {
            "type": [
              "integer",
              "null"
            ],
            "description": "Opens that project's detail panel. Clears the other two selected*Id fields."
          },
          "selectedBuildingId": {
            "type": [
              "integer",
              "null"
            ],
            "description": "Opens that building's detail panel. Clears the other two selected*Id fields."
          },
          "selectedIds": {
            "type": "array",
            "items": {
              "type": "integer"
            },
            "maxItems": 250,
            "description": "Ids of whichever kind `granularity` currently names (area ids when granularity is 'areas', project ids when 'projects', etc — one array, not three, because only one kind is shown at a time). Empty (the default) shows every entity matching granularity/usage/dates; a non-empty list scopes the map to EXACTLY those ids and the map automatically zooms to fit them — this is how to answer 'show me X and Y on the map' or 'zoom to X', no viewport math needed. Resolve names to ids first — with find_entity for one name, or get_map_targets for several at once — never guess an id."
          },
          "viewport": {
            "type": "object",
            "description": "Explicit camera control. Prefer selectedIds for 'show me X' requests — the map fits itself automatically. Use this only for a viewport the selection can't express (e.g. 'zoom out to see all of Dubai', 'tilt the camera').",
            "properties": {
              "lng": {
                "type": "number"
              },
              "lat": {
                "type": "number"
              },
              "zoom": {
                "type": "number"
              },
              "pitch": {
                "type": "number",
                "description": "Degrees; 0 is straight down."
              },
              "bearing": {
                "type": "number",
                "description": "Degrees; 0 is north up."
              }
            },
            "required": [
              "lng",
              "lat",
              "zoom",
              "pitch",
              "bearing"
            ],
            "additionalProperties": false
          }
        },
        "additionalProperties": false
      },
      "explanation": {
        "type": "string",
        "description": "One short sentence for the user about what you changed and why, e.g. 'Plotted the five fastest-growing areas.'"
      }
    },
    "additionalProperties": false
  }
};
