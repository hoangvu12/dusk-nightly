export const UI_TOOL_DEFINITIONS = [
  {
    name: "show_ui",
    description:
      "Show a UI card in this chat, built from A2UI v1.0 components in dusk's design: an answer the person acts on with a tap, such as a booking to confirm or a few next steps to pick from. A yes or no, a single question or a time to pick still go in show_widget; data and comparisons in a markdown table; a game or a custom app in show_html. `messages` is a list of A2UI v1.0 messages for one card: a createSurface {surfaceId, catalogId:\"https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json\"}, then an updateComponents {surfaceId, components} with a flat list of components, each with an id; the tree starts at the one with id \"root\", and children are named by id. Each message also carries version:\"1.0\". Components: Text{text, variant?:\"body\"|\"caption\"}, where a text starting with # to ##### is a heading and #### is a card title, Row{children:[ids], justify?, align?} and Column{children:[ids], justify?, align?}, Card{child:id}, Button{child:id of its Text, variant?:\"default\"|\"primary\"|\"borderless\", action:{event:{name, context?:{literal values}}}}; a weight on a direct child of a Row or Column shares out its room. Card data: JSON in createSurface's dataModel, or an updateDataModel {surfaceId, path?, value} message; a Text's text or a context value reads it with {\"@path\":\"/a/b\"}. A Row or Column's children may be a template {componentId, path:\"/items\"}, drawn once for each item of that array; inside it a path without a leading / reads the item and {\"@call\":\"@index\"} is its place from 0. sendDataModel:true on createSurface puts all the card data on every tap. Example: [{version:\"1.0\",createSurface:{surfaceId:\"booking\",catalogId:\"https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json\"}},{version:\"1.0\",updateComponents:{surfaceId:\"booking\",components:[{id:\"root\",component:\"Card\",child:\"body\"},{id:\"body\",component:\"Column\",children:[\"title\",\"book\"]},{id:\"title\",component:\"Text\",text:\"#### Table for two, Friday 19:30\"},{id:\"book_label\",component:\"Text\",text:\"Book it\"},{id:\"book\",component:\"Button\",child:\"book_label\",variant:\"primary\",action:{event:{name:\"book_table\",context:{table:12}}}}]}}]. A tap arrives as the person's next message, their own request in the button's words, with the action name, card, button and context. Returns the card id and version. Keep it small: at most 250 components. Not available in rooms.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        messages: { type: "array", items: { type: "object", additionalProperties: true }, description: "A2UI v1.0 messages for one card: createSurface, then updateComponents and updateDataModel." },
      },
      required: ["messages"],
    },
  },
];
