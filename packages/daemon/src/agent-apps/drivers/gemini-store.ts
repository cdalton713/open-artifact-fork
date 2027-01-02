/**
 * Gemini 1.159.4 stores the local MCP connectors shown in Customize in Core Data. Use macOS's own Core Data
 * framework through JavaScript for Automation (no UI scripting or developer tools). Core Data checks the model
 * against the existing store, allocates IDs and saves one transaction including its persistent history. Never
 * migrate the store, create one on Gemini's behalf, or write its SQLite tables ourselves.
 */
export const GEMINI_MODEL = `
ObjC.import('CoreData');
const server = 'PersistentCustomLocalMcpServer';
function connectorModel() {
  const entity = $.NSEntityDescription.alloc.init;
  entity.name = server;
  entity.renamingIdentifier = server;
  const properties = $.NSMutableArray.alloc.init;
  function field(name, type, optional) {
    const attr = $.NSAttributeDescription.alloc.init;
    attr.name = name;
    attr.renamingIdentifier = name;
    attr.attributeType = type;
    attr.optional = !!optional;
    if (name === 'arguments') attr.valueTransformerName = 'NSSecureUnarchiveFromData';
    if (name === 'isBundled') attr.defaultValue = $(false);
    properties.addObject(attr);
  }
  field('arguments', $.NSTransformableAttributeType);
  field('id', $.NSStringAttributeType);
  field('sandboxConfigData', $.NSBinaryDataAttributeType, true);
  field('supportedOperationsData', $.NSBinaryDataAttributeType, true);
  field('serverDescription', $.NSStringAttributeType, true);
  field('environmentVariables', $.NSBinaryDataAttributeType);
  field('command', $.NSStringAttributeType);
  field('name', $.NSStringAttributeType, true);
  field('isBundled', $.NSBooleanAttributeType);
  entity.properties = properties;
  entity.uniquenessConstraints = [['id']];
  const model = $.NSManagedObjectModel.alloc.init;
  model.entities = $.NSArray.arrayWithObject(entity);
  return model;
}
`;

/** Values from the computer, including the command and the tool schemas, are data passed in argv. */
export const CHANGE_GEMINI_CONNECTOR = GEMINI_MODEL + `
function run(argv) {
  const url = $.NSURL.fileURLWithPath(argv[0]);
  const change = JSON.parse(argv[1]);
  const model = connectorModel();
  const error = Ref();
  const metadata = $.NSPersistentStoreCoordinator.metadataForPersistentStoreOfTypeURLOptionsError(
    $.NSSQLiteStoreType, url, $.NSDictionary.alloc.init, error);
  if (!metadata.js || !model.isConfigurationCompatibleWithStoreMetadata($(), metadata)) return 'unsupported';

  const coordinator = $.NSPersistentStoreCoordinator.alloc.initWithManagedObjectModel(model);
  const options = $.NSMutableDictionary.alloc.init;
  options.setObjectForKey($(true), $.NSPersistentHistoryTrackingKey);
  options.setObjectForKey($(true), $.NSPersistentStoreRemoteChangeNotificationPostOptionKey);
  const store = coordinator.addPersistentStoreWithTypeConfigurationURLOptionsError($.NSSQLiteStoreType, $(), url, options, error);
  if (!store.js) return 'failed';
  const context = $.NSManagedObjectContext.alloc.initWithConcurrencyType($.NSMainQueueConcurrencyType);
  context.persistentStoreCoordinator = coordinator;
  const query = $.NSFetchRequest.fetchRequestWithEntityName(server);
  query.predicate = $.NSPredicate.predicateWithFormatArgumentArray('isBundled == NO AND command == %@', [change.command]);
  const rows = context.executeFetchRequestError(query, error);
  if (!rows.js) return 'failed';
  const count = Number(rows.count);
  if (change.remove) {
    for (let i = 0; i < count; i++) context.deleteObject(rows.objectAtIndex(i));
  } else {
    // Do not overwrite a connector added or replaced in Gemini since the approval check.
    if (change.create ? count || !change.access : !count) return 'changed';
    const data = value => $(JSON.stringify(value)).dataUsingEncoding($.NSUTF8StringEncoding);
    let row;
    if (change.create) {
      row = $.NSEntityDescription.insertNewObjectForEntityForNameInManagedObjectContext(server, context);
      row.setValueForKey($(change.id), 'id');
      row.setValueForKey($('Open Artifacts'), 'name');
      row.setValueForKey($('Create and edit live local artifacts, including slides, docs, whiteboards, and dashboards.'), 'serverDescription');
      row.setValueForKey($(change.command), 'command');
      row.setValueForKey($.NSArray.alloc.init, 'arguments');
      row.setValueForKey(data({}), 'environmentVariables');
      row.setValueForKey($(false), 'isBundled');
    } else {
      for (let i = 0; i < count; i++) {
        const candidate = rows.objectAtIndex(i);
        if (ObjC.unwrap(candidate.valueForKey('id')) === change.id) row = candidate;
      }
      if (!row) return 'changed';
    }
    if (change.access) row.setValueForKey(data(change.access), 'sandboxConfigData');
    row.setValueForKey(data(change.operations), 'supportedOperationsData');
  }
  return context.save(error) ? 'ok' : 'failed';
}
`;
