export const UI_TOOL_DEFINITIONS = [
  {
    name: "show_ui",
    description:
      "Show a UI card in this chat: an interface the person uses and you keep updating, like a booking form, a filtered dashboard, a checklist or a picker. A quick question goes in show_widget, data to read in a markdown table, a game or app in show_html. `messages` are A2UI v1.0 messages for one card, e.g. [{version:\"1.0\",createSurface:{surfaceId:\"s\",catalogId:\"https://dusk.bot/a2ui/v1_0/catalog.json\"}},{version:\"1.0\",updateComponents:{surfaceId:\"s\",components:[{id:\"root\",component:\"Column\",children:[\"t\",\"b\"]},{id:\"t\",component:\"Text\",text:\"#### Table for 2, Fri 19:30\"},{id:\"l\",component:\"Text\",text:\"Book it\"},{id:\"b\",component:\"Button\",child:\"l\",action:{event:{name:\"book\"}}}]}}]: a flat list from id \"root\", children by id. Components: Text{text,variant?:\"caption\"}, Image|Video|AudioPlayer{url}, Icon{name:lucide}, Row|Column|List|Carousel{children}, Card{child}, Tabs{tabs:[{title,child}]}, Divider, Modal{trigger:Button id,content}, Button{child:Text id,variant?:\"primary\"|\"borderless\",action:{event:{name,context?}}}, Badge{text,color?}, Progress{value 0-1}, Markdown{text}, CodeBlock{code,language?}, Table{columns:[{header,field}],rows}, Chart{type:\"bar\"|\"line\"|\"area\"|\"pie\",data,xField,series:[{field,label?}]}; inputs {label,value:{\"@path\":\"/x\"}}, saving what the person enters: TextField{variant?:\"longText\"|\"number\"}, CheckBox, ChoicePicker{options:[{label,value}],variant?:\"multipleSelection\",displayStyle?:\"chips\"}, Slider{min,max}, DateTimeInput{enableDate?,enableTime?}, NumberStepper{min?,max?}. Card data: createSurface's dataModel or updateDataModel{surfaceId,path?,value}; a value reads it as {\"@path\":\"/x\"} or calls {\"@call\":name,args}: an A2UI basic function, or filter{array,field,operator:\"equals\"|\"notEquals\"|\"contains\",value} narrowing rows live. children:{componentId,path:\"/items\"} repeats per item; paths without a leading / read the item. A Button's @checks:[{condition,message}] stop a send that fails. A tap arrives as the person's next message, their own request in the button's words, with its context, and all card data if createSurface had sendDataModel:true. Returns the card id and version. To change it, call with card_id and only what changed; the same id replaces a component. done:true makes it a read-only record; deleteSurface with card_id takes it back. At most 250 components, no passwords. Not in rooms.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        messages: { type: "array", items: { type: "object", additionalProperties: true }, description: "A2UI v1.0 messages for one card: createSurface, then updateComponents and updateDataModel; with card_id, updateComponents, updateDataModel or deleteSurface." },
        card_id: { type: "string", description: "The card id show_ui returned, to update, finish or delete that card." },
        done: { type: "boolean", description: "true finishes the card: read-only from now on." },
      },
      required: ["messages"],
    },
  },
];
