import type { ODataBatchEventRequest, ODataContextBindingEvent, ODataCreateActivateEvent, ODataEntity, ODataModelEvent, ODataModelEventResponse, ODataPropertyType } from '../../src'
import { describe, expect, it, vi } from 'vitest'
import { computed, effectScope, nextTick, shallowRef, watchEffect } from 'vue'
import { createODataV2Model, createODataV4Model, getODataV4MetaPath, ODataBatchResetError, ODataContext, ODataRequestError, ODataV2CountModes, useODataBatchGroup, useODataContext, useODataDraftEditor, useODataDraftNewAction, useODataDraftSession, useODataList, useODataMessages, useODataProperty, useODataV2DraftSession } from '../../src'
import { rememberBoundCollectionPath } from '../../src/contextInternals'
import { parseODataBoundActionDefaultValues } from '../../src/operations'
import { getODataV4PathReductions } from '../../src/v4Metadata'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

const reciprocalNavigationMetadata = `<edmx:Edmx xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx" Version="4.0"><edmx:DataServices><Schema xmlns="http://docs.oasis-open.org/odata/ns/edm" Namespace="Example" Alias="ExampleAlias"><EntityType Name="Order"><NavigationProperty Name="ToItems" Type="Collection(ExampleAlias.Item)" Partner="ToOrder"/><Property Name="Note" Type="Edm.String"/></EntityType><EntityType Name="Item"><NavigationProperty Name="ToOrder" Type="ExampleAlias.Order" Partner="ToItems"/><Property Name="Note" Type="Edm.String"/></EntityType><EntityContainer Name="Container"><EntitySet Name="Orders" EntityType="ExampleAlias.Order"/></EntityContainer></Schema></edmx:DataServices></edmx:Edmx>`
const operationPathMetadata = `<edmx:Edmx xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx" Version="4.0"><edmx:DataServices><Schema xmlns="http://docs.oasis-open.org/odata/ns/edm" Namespace="reduce.path" Alias="R"><EntityType Name="A"><Property Name="Value" Type="Edm.String"/><NavigationProperty Name="AtoB" Type="R.B" Partner="BtoA"/><NavigationProperty Name="AtoDs" Type="Collection(R.D)" Partner="DtoA"/></EntityType><EntityType Name="B"><Property Name="Value" Type="Edm.String"/><NavigationProperty Name="BtoA" Type="R.A" Partner="AtoB"/></EntityType><EntityType Name="D"><Property Name="Value" Type="Edm.String"/><NavigationProperty Name="DtoA" Type="R.A" Partner="AtoDs"/></EntityType><EntityType Name="ExtendedA" BaseType="R.A"><Property Name="Extra" Type="Edm.String"/></EntityType><Action Name="Action" IsBound="true"><Parameter Name="_it" Type="R.A"/><Parameter Name="foo" Type="Edm.String"/></Action><Action Name="Action" IsBound="true"><Parameter Name="Value" Type="R.D"/></Action><Action Name="Action" IsBound="true"><Parameter Name="_it" Type="Collection(R.B)"/></Action><Function Name="Function" IsBound="true"><Parameter Name="_it" Type="R.D"/></Function><Function Name="Function" IsBound="true"><Parameter Name="_it" Type="R.D"/><Parameter Name="Value" Type="Edm.Int32"/></Function><EntityContainer Name="Container"><EntitySet Name="As" EntityType="R.A"/><EntitySet Name="Bs" EntityType="R.B"/><EntitySet Name="Ds" EntityType="R.D"/></EntityContainer></Schema></edmx:DataServices></edmx:Edmx>`
const v4MetaModelMetadata = `<edmx:Edmx xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx" Version="4.0"><edmx:DataServices><Schema xmlns="http://docs.oasis-open.org/odata/ns/edm" Namespace="Example" Alias="E"><EntityType Name="Product"><Key><PropertyRef Name="ID"/></Key><Property Name="ID" Type="Edm.Int32" Nullable="false"/><Property Name="Name" Type="Edm.String" MaxLength="120"><Annotation Term="Org.OData.Core.V1.Description" String="Product display name"/></Property></EntityType><EntityContainer Name="Container" IsDefaultEntityContainer="true"><EntitySet Name="Products" EntityType="E.Product"/></EntityContainer><Annotations Target="E.Product/Name"><Annotation Term="Org.OData.Core.V1.Computed" Bool="true"/></Annotations></Schema></edmx:DataServices></edmx:Edmx>`
const v4KeyPredicateMetadata = `<edmx:Edmx xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx" Version="4.0"><edmx:DataServices><Schema xmlns="http://docs.oasis-open.org/odata/ns/edm" Namespace="Example" Alias="E"><ComplexType Name="Details"><Property Name="Code" Type="Edm.String"/></ComplexType><EnumType Name="Priority" UnderlyingType="Edm.Int32"><Member Name="High" Value="1"/></EnumType><EntityType Name="Product"><Key><PropertyRef Name="Details/Code" Alias="TenantKey"/><PropertyRef Name="ID"/></Key><Property Name="Details" Type="E.Details"/><Property Name="ID" Type="Edm.Int32"/><Property Name="Priority" Type="E.Priority"/></EntityType><EntityType Name="PriorityKey"><Key><PropertyRef Name="Priority"/></Key><Property Name="Priority" Type="E.Priority"/></EntityType><EntityType Name="NoKey"><Property Name="Name" Type="Edm.String"/></EntityType><EntityContainer Name="Container" IsDefaultEntityContainer="true"><EntitySet Name="Products" EntityType="E.Product"/><EntitySet Name="Priorities" EntityType="E.PriorityKey"/><EntitySet Name="NoKeys" EntityType="E.NoKey"/></EntityContainer></Schema></edmx:DataServices></edmx:Edmx>`
const v4CanonicalNavigationMetadata = `<edmx:Edmx xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx" Version="4.0"><edmx:DataServices><Schema xmlns="http://docs.oasis-open.org/odata/ns/edm" Namespace="Example" Alias="E"><EntityType Name="Product"><Key><PropertyRef Name="ID"/></Key><Property Name="ID" Type="Edm.Int32"/><NavigationProperty Name="Category" Type="E.Category"/></EntityType><EntityType Name="Category"><Key><PropertyRef Name="ID"/></Key><Property Name="ID" Type="Edm.Int32"/></EntityType><EntityType Name="Order"><Key><PropertyRef Name="ID"/></Key><Property Name="ID" Type="Edm.Int32"/><NavigationProperty Name="Items" Type="Collection(E.Item)" ContainsTarget="true"/></EntityType><EntityType Name="Item"><Key><PropertyRef Name="ID"/></Key><Property Name="ID" Type="Edm.Int32"/></EntityType><EntityContainer Name="Container" IsDefaultEntityContainer="true"><EntitySet Name="Products" EntityType="E.Product"><NavigationPropertyBinding Path="Category" Target="Container/Categories"/></EntitySet><EntitySet Name="Categories" EntityType="E.Category"/><EntitySet Name="Orders" EntityType="E.Order"/></EntityContainer></Schema></edmx:DataServices></edmx:Edmx>`

function batchResponse(status = 204, statusText = 'No Content', payload = ''): Response {
  const innerHeaders = payload ? 'Content-Type: application/json\r\n' : ''
  const body = [
    '--batchresponse',
    'Content-Type: multipart/mixed; boundary=changesetresponse',
    '',
    '--changesetresponse',
    'Content-Type: application/http',
    'Content-Transfer-Encoding: binary',
    'Content-ID: 1',
    '',
    `HTTP/1.1 ${status} ${statusText}`,
    `${innerHeaders}`,
    payload,
    '--changesetresponse--',
    '--batchresponse--',
    '',
  ].join('\r\n')
  return new Response(body, { headers: { 'content-type': 'multipart/mixed; boundary=batchresponse' } })
}

function updateAndSideEffectsBatchResponse(payload: unknown): Response {
  const body = [
    '--batchresponse',
    'Content-Type: multipart/mixed; boundary=changesetresponse',
    '',
    '--changesetresponse',
    'Content-Type: application/http',
    'Content-Transfer-Encoding: binary',
    'Content-ID: 1',
    '',
    'HTTP/1.1 204 No Content',
    '',
    '',
    '--changesetresponse--',
    '--batchresponse',
    'Content-Type: application/http',
    'Content-Transfer-Encoding: binary',
    '',
    'HTTP/1.1 200 OK',
    'Content-Type: application/json',
    '',
    JSON.stringify(payload),
    '--batchresponse--',
    '',
  ].join('\r\n')
  return new Response(body, { headers: { 'content-type': 'multipart/mixed; boundary=batchresponse' } })
}

function readBatchResponse(parts: Array<{ status?: number, statusText?: string, contentType?: string, body: string }>): Response {
  const body = [
    ...parts.flatMap((part) => {
      const status = part.status ?? 200
      const statusText = part.statusText ?? (status >= 200 && status < 300 ? 'OK' : 'Bad Request')
      return [
        '--batchresponse',
        'Content-Type: application/http',
        'Content-Transfer-Encoding: binary',
        '',
        `HTTP/1.1 ${status} ${statusText}`,
        ...(part.contentType ? [`Content-Type: ${part.contentType}`] : []),
        '',
        part.body,
      ]
    }),
    '--batchresponse--',
    '',
  ].join('\r\n')
  return new Response(body, { headers: { 'content-type': 'multipart/mixed; boundary=batchresponse' } })
}

function createEntryExpandBatchResponse(options: {
  postStatus?: number
  postPayload?: unknown
  expandStatus?: number
  expandPayload?: unknown
  includeExpandResponse?: boolean
}): Response {
  const postStatus = options.postStatus ?? 201
  const expandStatus = options.expandStatus ?? 200
  const postPayload = options.postPayload ?? (postStatus >= 400 ? { error: { message: { value: 'Create failed' } } } : { ID: 1, __metadata: { uri: 'Products(1)' } })
  const postBody = postStatus >= 400 ? postPayload : { d: postPayload }
  const expandPayload = options.expandPayload ?? (expandStatus >= 400 ? { error: { message: { value: 'Expansion failed' } } } : { ToItems: [{ ID: 10 }] })
  const expandBody = expandStatus >= 400 ? expandPayload : { d: expandPayload }
  const expansionResponseLines: string[] = []
  if (options.includeExpandResponse !== false) {
    expansionResponseLines.push(
      '--batchresponse',
      'Content-Type: application/http',
      'Content-Transfer-Encoding: binary',
      '',
      `HTTP/1.1 ${expandStatus} ${expandStatus === 200 ? 'OK' : 'Internal Server Error'}`,
      'Content-Type: application/json',
      '',
      JSON.stringify(expandBody),
    )
  }
  const body = [
    '--batchresponse',
    'Content-Type: multipart/mixed; boundary=changesetresponse',
    '',
    '--changesetresponse',
    'Content-Type: application/http',
    'Content-Transfer-Encoding: binary',
    'Content-ID: 1',
    '',
    `HTTP/1.1 ${postStatus} ${postStatus === 201 ? 'Created' : 'Bad Request'}`,
    'Content-Type: application/json',
    '',
    JSON.stringify(postBody),
    '--changesetresponse--',
    ...expansionResponseLines,
    '--batchresponse--',
    '',
  ].join('\r\n')
  return new Response(body, { headers: { 'content-type': 'multipart/mixed; boundary=batchresponse' } })
}

function multiChangeSetBatchResponse(changeSetSizes: number[]): Response {
  let contentId = 1
  const parts = changeSetSizes.map((responseCount, index) => {
    const boundary = `changesetresponse${index + 1}`
    const responses = Array.from({ length: responseCount }, () => {
      const response = [
        `--${boundary}`,
        'Content-Type: application/http',
        'Content-Transfer-Encoding: binary',
        `Content-ID: ${contentId++}`,
        '',
        'HTTP/1.1 204 No Content',
        '',
        '',
      ].join('\r\n')
      return response
    })
    return [
      '--batchresponse',
      `Content-Type: multipart/mixed; boundary=${boundary}`,
      '',
      ...responses,
      `--${boundary}--`,
    ].join('\r\n')
  })
  return new Response([...parts, '--batchresponse--', ''].join('\r\n'), {
    headers: { 'content-type': 'multipart/mixed; boundary=batchresponse' },
  })
}

const draftMetadata = `<?xml version="1.0"?>
<edmx:Edmx xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx" xmlns:edm="http://docs.oasis-open.org/odata/ns/edm">
  <edmx:DataServices><edm:Schema Namespace="com.example" Alias="Example">
    <edm:EntityType Name="Product"><edm:Key><edm:PropertyRef Name="ID" /><edm:PropertyRef Name="Code" /></edm:Key><edm:Property Name="ID" Type="Edm.Int32" /><edm:Property Name="Code" Type="Edm.String" /></edm:EntityType>
    <edm:ComplexType Name="CreateProductDefaults"><edm:Property Name="Category" Type="Edm.String" /><edm:Property Name="Region" Type="Edm.String" /><edm:Property Name="Comment" Type="Edm.String" /><edm:Property Name="Priority" Type="Edm.Int32" /></edm:ComplexType>
    <edm:EntityContainer Name="Container"><edm:EntitySet Name="Products" EntityType="Example.Product" /></edm:EntityContainer>
    <edm:Action Name="CreateProduct" IsBound="true">
      <edm:Parameter Name="bindingParameter" Type="Collection(Example.Product)" Nullable="false" />
      <edm:Parameter Name="Category" Type="Edm.String" Nullable="false" MaxLength="40" />
      <edm:Parameter Name="Region" Type="Edm.String" />
      <edm:Parameter Name="Comment" Type="Edm.String" />
      <edm:Parameter Name="Priority" Type="Edm.Int32" />
      <edm:ReturnType Type="Example.Product" />
      <edm:Annotation Term="Common.DefaultValuesFunction" String="Example.GetCreateDefaults" />
    </edm:Action>
    <edm:Function Name="GetCreateDefaults" IsBound="true">
      <edm:Parameter Name="bindingParameter" Type="Collection(com.example.Product)" Nullable="false" />
      <edm:Parameter Name="Category" Type="Edm.String" />
      <edm:Parameter Name="Region" Type="Edm.String" />
      <edm:Parameter Name="Comment" Type="Edm.String" />
      <edm:ReturnType Type="Example.CreateProductDefaults" />
    </edm:Function>
    <edm:Annotations Target="Example.CreateProduct/Category">
      <edm:Annotation Term="Common.Label" String="Product category" />
      <edm:Annotation Term="Common.FieldControl" EnumMember="Common.FieldControlType/Mandatory" />
      <edm:Annotation Term="UI.ParameterDefaultValue" String="Hardware" />
    </edm:Annotations>
    <edm:Annotations Target="Example.CreateProduct/Region">
      <edm:Annotation Term="UI.ParameterDefaultValue" Path="/UserDefaults/Region" />
    </edm:Annotations>
    <edm:Annotations Target="Example.CreateProduct/Comment">
      <edm:Annotation Term="Core.OptionalParameter"><edm:Record><edm:PropertyValue Property="DefaultValue" String="new" /></edm:Record></edm:Annotation>
    </edm:Annotations>
    <edm:Action Name="Edit" IsBound="true"><edm:Parameter Name="bindingParameter" Type="Example.Product" /></edm:Action>
    <edm:Action Name="Activate" IsBound="true"><edm:Parameter Name="bindingParameter" Type="Example.Product" /></edm:Action>
    <edm:Action Name="Discard" IsBound="true"><edm:Parameter Name="bindingParameter" Type="Example.Product" /></edm:Action>
    <edm:Action Name="Prepare" IsBound="true"><edm:Parameter Name="bindingParameter" Type="Example.Product" /></edm:Action>
  </edm:Schema></edmx:DataServices>
  <edm:Annotations Target="Example.Container/Products"><edm:Annotation Term="Common.DraftRoot"><edm:Record>
    <edm:PropertyValue Property="EditAction" String="Example.Edit" />
    <edm:PropertyValue Property="ActivationAction" String="Example.Activate" />
    <edm:PropertyValue Property="DiscardAction" String="Example.Discard" />
    <edm:PropertyValue Property="PreparationAction" String="Example.Prepare" />
    <edm:PropertyValue Property="NewAction" String="Example.CreateProduct" />
  </edm:Record></edm:Annotation></edm:Annotations>
</edmx:Edmx>`

const v2DraftMetadata = `<?xml version="1.0"?>
<edmx:Edmx xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx" xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata" xmlns:sap="http://www.sap.com/Protocols/SAPData" xmlns:edm="http://schemas.microsoft.com/ado/2008/09/edm" Version="1.0">
  <edmx:DataServices m:DataServiceVersion="2.0"><edm:Schema Namespace="Demo" Alias="Example">
    <edm:EntityType Name="Order"><edm:Key><edm:PropertyRef Name="ActiveOrderID" /><edm:PropertyRef Name="OrderDraftUUID" /></edm:Key><edm:Property Name="ActiveOrderID" Type="Edm.String" /><edm:Property Name="OrderDraftUUID" Type="Edm.Guid" /><edm:Property Name="IsActiveEntity" Type="Edm.Boolean" /></edm:EntityType>
    <edm:EntityContainer Name="Container" m:IsDefaultEntityContainer="true">
      <edm:EntitySet Name="Orders" EntityType="Example.Order" />
      <edm:FunctionImport Name="OrderEdit" ReturnType="Demo.Order" EntitySet="Orders" m:HttpMethod="POST" sap:action-for="Demo.Order"><edm:Parameter Name="ActiveOrderID" Type="Edm.String" Mode="In" /><edm:Parameter Name="OrderDraftUUID" Type="Edm.Guid" Mode="In" /></edm:FunctionImport>
      <edm:FunctionImport Name="OrderActivation" ReturnType="Demo.Order" EntitySet="Orders" m:HttpMethod="POST" sap:action-for="Demo.Order"><edm:Parameter Name="ActiveOrderID" Type="Edm.String" Mode="In" /><edm:Parameter Name="OrderDraftUUID" Type="Edm.Guid" Mode="In" /><edm:Parameter Name="SideEffectsQualifier" Type="Edm.String" Mode="In" Nullable="true" /></edm:FunctionImport>
      <edm:FunctionImport Name="OrderPreparation" ReturnType="Demo.Order" EntitySet="Orders" m:HttpMethod="POST" sap:action-for="Demo.Order"><edm:Parameter Name="ActiveOrderID" Type="Edm.String" Mode="In" /><edm:Parameter Name="OrderDraftUUID" Type="Edm.Guid" Mode="In" /><edm:Parameter Name="SideEffectsQualifier" Type="Edm.String" Mode="In" Nullable="true" /></edm:FunctionImport>
      <edm:FunctionImport Name="OrderNew" ReturnType="Demo.Order" EntitySet="Orders" m:HttpMethod="POST"><edm:Parameter Name="ActiveOrderID" Type="Edm.String" Mode="In" /></edm:FunctionImport>
    </edm:EntityContainer>
    <edm:Annotations Target="Example.Container/Orders"><edm:Annotation Term="Common.DraftRoot"><edm:Record>
      <edm:PropertyValue Property="EditAction" String="Example.Container/OrderEdit" /><edm:PropertyValue Property="ActivationAction" String="Example.Container/OrderActivation" /><edm:PropertyValue Property="PreparationAction" String="Example.Container/OrderPreparation" /><edm:PropertyValue Property="NewAction" String="Example.Container/OrderNew" />
    </edm:Record></edm:Annotation></edm:Annotations>
  </edm:Schema></edmx:DataServices>
</edmx:Edmx>`

const actionDefaultsMetadata = `<?xml version="1.0"?>
<edmx:Edmx xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx" xmlns:edm="http://docs.oasis-open.org/odata/ns/edm">
  <edmx:DataServices><edm:Schema Namespace="com.example" Alias="Example">
    <edm:EntityType Name="Product"><edm:Key><edm:PropertyRef Name="ID" /></edm:Key><edm:Property Name="ID" Type="Edm.Int32" /></edm:EntityType>
    <edm:ComplexType Name="ActionDefaults"><edm:Property Name="Discount" Type="Edm.Int32" /><edm:Property Name="Reason" Type="Edm.String" /></edm:ComplexType>
    <edm:Action Name="SetDiscount" IsBound="true">
      <edm:Parameter Name="bindingParameter" Type="Example.Product" />
      <edm:Parameter Name="Category" Type="Edm.String" />
    </edm:Action>
    <edm:Function Name="GetDiscountDefaults" IsBound="true">
      <edm:Parameter Name="bindingParameter" Type="com.example.Product" />
      <edm:Parameter Name="Category" Type="Edm.String" />
      <edm:ReturnType Type="Example.ActionDefaults" />
    </edm:Function>
    <edm:EntityContainer Name="Container"><edm:EntitySet Name="Products" EntityType="Example.Product" /></edm:EntityContainer>
    <edm:Annotations Target="Example.SetDiscount(Example.Product,Edm.String)">
      <edm:Annotation Term="Common.DefaultValuesFunction" String="Example.GetDiscountDefaults" />
    </edm:Annotations>
  </edm:Schema></edmx:DataServices>
</edmx:Edmx>`

const deepCreateMetadata = `<?xml version="1.0"?>
<edmx:Edmx xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx" xmlns:edm="http://schemas.microsoft.com/ado/2008/09/edm">
  <edmx:DataServices><edm:Schema Namespace="Demo" Alias="Example">
    <edm:EntityType Name="Order"><edm:Key><edm:PropertyRef Name="ID" /></edm:Key><edm:Property Name="ID" Type="Edm.Int32" /><edm:Property Name="Name" Type="Edm.String" />
      <edm:NavigationProperty Name="Items" Relationship="Example.OrderItems" FromRole="Order" ToRole="Items" />
      <edm:NavigationProperty Name="Customer" Relationship="Demo.OrderCustomer" FromRole="Order" ToRole="Customer" />
    </edm:EntityType>
    <edm:EntityType Name="Item"><edm:Key><edm:PropertyRef Name="ID" /></edm:Key><edm:Property Name="ID" Type="Edm.Int32" /><edm:Property Name="Name" Type="Edm.String" /></edm:EntityType>
    <edm:EntityType Name="Customer"><edm:Key><edm:PropertyRef Name="ID" /></edm:Key><edm:Property Name="ID" Type="Edm.Int32" /></edm:EntityType>
    <edm:Association Name="OrderItems"><edm:End Type="Demo.Order" Role="Order" Multiplicity="1" /><edm:End Type="Demo.Item" Role="Items" Multiplicity="*" /></edm:Association>
    <edm:Association Name="OrderCustomer"><edm:End Type="Demo.Order" Role="Order" Multiplicity="1" /><edm:End Type="Demo.Customer" Role="Customer" Multiplicity="0..1" /></edm:Association>
    <edm:EntityContainer Name="Container" m:IsDefaultEntityContainer="true" xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata">
      <edm:EntitySet Name="Orders" EntityType="Example.Order" /><edm:EntitySet Name="Items" EntityType="Demo.Item" /><edm:EntitySet Name="Customers" EntityType="Demo.Customer" />
      <edm:AssociationSet Name="Orders_Items" Association="Demo.OrderItems"><edm:End Role="Order" EntitySet="Orders" /><edm:End Role="Items" EntitySet="Items" /></edm:AssociationSet>
      <edm:AssociationSet Name="Orders_Customer" Association="Example.OrderCustomer"><edm:End Role="Order" EntitySet="Orders" /><edm:End Role="Customer" EntitySet="Customers" /></edm:AssociationSet>
    </edm:EntityContainer>
  </edm:Schema></edmx:DataServices></edmx:Edmx>`

const v2KeyMetadata = `<?xml version="1.0"?>
<edmx:Edmx xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx" xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata" xmlns:edm="http://schemas.microsoft.com/ado/2008/09/edm" Version="1.0">
  <edmx:DataServices m:DataServiceVersion="2.0"><edm:Schema Namespace="Demo" Alias="Example">
    <edm:EntityType Name="Product"><edm:Key><edm:PropertyRef Name="ProductID" /></edm:Key><edm:Property Name="ProductID" Type="Edm.Int32" Nullable="false" /></edm:EntityType>
    <edm:EntityType Name="OrderDetail"><edm:Key><edm:PropertyRef Name="OrderID" /><edm:PropertyRef Name="ProductID" /></edm:Key><edm:Property Name="OrderID" Type="Edm.Int32" Nullable="false" /><edm:Property Name="ProductID" Type="Edm.Int32" Nullable="false" /></edm:EntityType>
    <edm:EntityType Name="Customer"><edm:Key><edm:PropertyRef Name="CustomerID" /></edm:Key><edm:Property Name="CustomerID" Type="Edm.String" Nullable="false" /></edm:EntityType>
    <edm:EntityType Name="GuidEntry"><edm:Key><edm:PropertyRef Name="ID" /></edm:Key><edm:Property Name="ID" Type="Edm.Guid" Nullable="false" /></edm:EntityType>
    <edm:EntityType Name="DecimalEntry"><edm:Key><edm:PropertyRef Name="ID" /></edm:Key><edm:Property Name="ID" Type="Edm.Decimal" Nullable="false" /></edm:EntityType>
    <edm:EntityType Name="LongEntry"><edm:Key><edm:PropertyRef Name="ID" /></edm:Key><edm:Property Name="ID" Type="Edm.Int64" Nullable="false" /></edm:EntityType>
    <edm:EntityType Name="DateTimeEntry"><edm:Key><edm:PropertyRef Name="ID" /></edm:Key><edm:Property Name="ID" Type="Edm.DateTime" Nullable="false" /></edm:EntityType>
    <edm:EntityType Name="DateTimeOffsetEntry"><edm:Key><edm:PropertyRef Name="ID" /></edm:Key><edm:Property Name="ID" Type="Edm.DateTimeOffset" Nullable="false" /></edm:EntityType>
    <edm:EntityType Name="TimeEntry"><edm:Key><edm:PropertyRef Name="ID" /></edm:Key><edm:Property Name="ID" Type="Edm.Time" Nullable="false" /></edm:EntityType>
    <edm:EntityContainer Name="Container" m:IsDefaultEntityContainer="true">
      <edm:EntitySet Name="Products" EntityType="Example.Product" />
      <edm:EntitySet Name="OrderDetails" EntityType="Example.OrderDetail" />
      <edm:EntitySet Name="Customers" EntityType="Example.Customer" />
      <edm:EntitySet Name="GuidEntries" EntityType="Example.GuidEntry" />
      <edm:EntitySet Name="DecimalEntries" EntityType="Example.DecimalEntry" />
      <edm:EntitySet Name="LongEntries" EntityType="Example.LongEntry" />
      <edm:EntitySet Name="DateTimeEntries" EntityType="Example.DateTimeEntry" />
      <edm:EntitySet Name="DateTimeOffsetEntries" EntityType="Example.DateTimeOffsetEntry" />
      <edm:EntitySet Name="TimeEntries" EntityType="Example.TimeEntry" />
    </edm:EntityContainer>
  </edm:Schema></edmx:DataServices>
</edmx:Edmx>`
const v2MessageScopeMetadata = v2KeyMetadata
  .replace('xmlns:edm="http://schemas.microsoft.com/ado/2008/09/edm"', 'xmlns:edm="http://schemas.microsoft.com/ado/2008/09/edm" xmlns:sap="http://www.sap.com/Protocols/SAPData"')
  .replace('<edm:EntityContainer Name="Container" m:IsDefaultEntityContainer="true">', '<edm:EntityContainer Name="Container" m:IsDefaultEntityContainer="true"><sap:message-scope-supported>true</sap:message-scope-supported>')

const v2AnnotationMetadata = `<?xml version="1.0"?>
<edmx:Edmx xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx" xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata" xmlns:edm="http://schemas.microsoft.com/ado/2008/09/edm" Version="1.0">
  <edmx:Reference Uri="https://example.test/odata/vocabularies/common.xml"><edmx:Include Namespace="Org.OData.Common.V1" Alias="Common" /></edmx:Reference>
  <edmx:DataServices m:DataServiceVersion="2.0"><edm:Schema Namespace="Demo" Alias="Example">
    <edm:EntityType Name="Product"><edm:Key><edm:PropertyRef Name="ID" /></edm:Key><edm:Property Name="ID" Type="Edm.Int32" /><edm:Property Name="Name" Type="Edm.String" /></edm:EntityType>
    <edm:EntityContainer Name="Container" m:IsDefaultEntityContainer="true"><edm:EntitySet Name="Products" EntityType="Example.Product" /></edm:EntityContainer>
    <edm:Annotations Target="Example.Product"><edm:Annotation Term="Common.Label" String="From metadata" /></edm:Annotations>
    <edm:Annotations Target="Example.Product/Name"><edm:Annotation Term="Common.Label" String="Product name" /></edm:Annotations>
    <edm:Annotations Target="Example.Container/Products"><edm:Annotation Term="Common.Label" String="Inline products" /></edm:Annotations>
  </edm:Schema></edmx:DataServices>
</edmx:Edmx>`

const v2MetaModelMetadata = `<?xml version="1.0"?>
<edmx:Edmx xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx" xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata" xmlns:edm="http://schemas.microsoft.com/ado/2008/09/edm" xmlns:sap="http://www.sap.com/Protocols/SAPData" Version="1.0">
  <edmx:Reference Uri="https://example.test/common.xml"><edmx:Include Namespace="Org.OData.Common.V1" Alias="Common" /></edmx:Reference>
  <edmx:DataServices m:DataServiceVersion="2.0"><edm:Schema Namespace="Demo" Alias="Example">
    <edm:EntityType Name="Product"><edm:Property Name="ID" Type="Edm.Int32" /><edm:Property Name="Name" Type="Edm.String" sap:label="Product name" /><edm:Property Name="Address" Type="Demo.Address" /><edm:NavigationProperty Name="ToSupplier" Relationship="Example.ProductToSupplier" FromRole="Product" ToRole="Supplier" /></edm:EntityType>
    <edm:ComplexType Name="Address"><edm:Property Name="City" Type="Edm.String" /></edm:ComplexType>
    <edm:EntityType Name="Supplier"><edm:Property Name="Name" Type="Edm.String" /></edm:EntityType>
    <edm:Association Name="ProductToSupplier"><edm:End Type="Demo.Product" Role="Product" Multiplicity="*" /><edm:End Type="Demo.Supplier" Role="Supplier" Multiplicity="1" /></edm:Association>
    <edm:EntityContainer Name="Container" m:IsDefaultEntityContainer="true">
      <edm:EntitySet Name="Products" EntityType="Example.Product" /><edm:EntitySet Name="Suppliers" EntityType="Example.Supplier" />
      <edm:AssociationSet Name="ProductSuppliers" Association="Demo.ProductToSupplier"><edm:End EntitySet="Products" Role="Product" /><edm:End EntitySet="Suppliers" Role="Supplier" /></edm:AssociationSet>
      <edm:FunctionImport Name="FindProducts" ReturnType="Collection(Demo.Product)" m:HttpMethod="GET"><edm:Parameter Name="search" Type="Edm.String" /></edm:FunctionImport>
    </edm:EntityContainer>
    <edm:Annotations Target="Example.Product/Name">
      <edm:Annotation Term="Common.Label" String="Product display name" />
      <edm:Annotation Term="com.sap.vocabularies.Common.v1.ValueList"><edm:Record Type="com.sap.vocabularies.Common.v1.ValueListType"><edm:PropertyValue Property="CollectionPath" String="Suppliers" /></edm:Record></edm:Annotation>
      <edm:Annotation Term="com.sap.vocabularies.Common.v1.ValueList" Qualifier="Compact"><edm:Record Type="com.sap.vocabularies.Common.v1.ValueListType"><edm:PropertyValue Property="CollectionPath" String="Suppliers" /></edm:Record></edm:Annotation>
    </edm:Annotations>
    <edm:Annotations Target="Example.Container/FindProducts/search"><edm:Annotation Term="com.sap.vocabularies.Common.v1.ValueList"><edm:Record Type="com.sap.vocabularies.Common.v1.ValueListType"><edm:PropertyValue Property="CollectionPath" String="Products" /></edm:Record></edm:Annotation></edm:Annotations>
  </edm:Schema></edmx:DataServices>
</edmx:Edmx>`

const v2CodeListMetadata = `<?xml version="1.0"?>
<edmx:Edmx xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx" xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata" xmlns:edm="http://schemas.microsoft.com/ado/2008/09/edm" Version="1.0">
  <edmx:Reference Uri="https://example.test/vocabularies.xml"><edmx:Include Namespace="com.sap.vocabularies.CodeList.v1" Alias="CodeList" /><edmx:Include Namespace="com.sap.vocabularies.Common.v1" Alias="Common" /></edmx:Reference>
  <edmx:DataServices m:DataServiceVersion="2.0"><edm:Schema Namespace="Demo" Alias="Example">
    <edm:EntityType Name="Currency"><edm:Key><edm:PropertyRef Name="Code" /></edm:Key><edm:Property Name="Code" Type="Edm.String" /><edm:Property Name="Name" Type="Edm.String" /><edm:Property Name="Scale" Type="Edm.Int32" /></edm:EntityType>
    <edm:EntityContainer Name="Container" m:IsDefaultEntityContainer="true"><edm:EntitySet Name="Currencies" EntityType="Example.Currency" /></edm:EntityContainer>
    <edm:Annotations Target="Example.Container">
      <edm:Annotation Term="CodeList.CurrencyCodes"><edm:Record><edm:PropertyValue Property="Url" String="./$metadata" /><edm:PropertyValue Property="CollectionPath" String="Currencies" /></edm:Record></edm:Annotation>
      <edm:Annotation Term="CodeList.UnitsOfMeasure"><edm:Record><edm:PropertyValue Property="Url" String="./$metadata" /><edm:PropertyValue Property="CollectionPath" String="Currencies" /></edm:Record></edm:Annotation>
    </edm:Annotations>
    <edm:Annotations Target="Example.Currency/Code">
      <edm:Annotation Term="Common.Text" Path="Name" />
      <edm:Annotation Term="Common.UnitSpecificScale" Path="Scale" />
      <edm:Annotation Term="CodeList.StandardCode" Path="Code" />
    </edm:Annotations>
  </edm:Schema></edmx:DataServices>
</edmx:Edmx>`

const v2DynamicValueListMetadata = `<?xml version="1.0"?>
<edmx:Edmx xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx" xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata" xmlns:edm="http://schemas.microsoft.com/ado/2008/09/edm" xmlns:sap="http://www.sap.com/Protocols/SAPData" Version="1.0">
  <edmx:Reference Uri="https://example.test/common.xml"><edmx:Include Namespace="com.sap.vocabularies.Common.v1" Alias="Common" /></edmx:Reference>
  <edmx:DataServices m:DataServiceVersion="2.0"><edm:Schema Namespace="Demo" Alias="Example">
    <edm:EntityType Name="Product"><edm:Key><edm:PropertyRef Name="ID" /></edm:Key><edm:Property Name="ID" Type="Edm.Int32" /><edm:Property Name="Name" Type="Edm.String" sap:value-list="standard" /><edm:Property Name="Category" Type="Edm.String" sap:value-list="standard" /></edm:EntityType>
    <edm:EntityContainer Name="Container" m:IsDefaultEntityContainer="true"><edm:EntitySet Name="Products" EntityType="Example.Product" /></edm:EntityContainer>
  </edm:Schema></edmx:DataServices>
</edmx:Edmx>`

const v2DynamicValueListAnnotations = `<?xml version="1.0"?>
<edmx:Edmx xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx" xmlns:edm="http://docs.oasis-open.org/odata/ns/edm">
  <edmx:Reference Uri="https://example.test/common.xml"><edmx:Include Namespace="com.sap.vocabularies.Common.v1" Alias="Common" /></edmx:Reference>
  <edm:Schema Namespace="Demo" Alias="Example">
    <edm:Annotations Target="Example.Product/Name"><edm:Annotation Term="Common.ValueList"><edm:Record Type="Common.ValueListType"><edm:PropertyValue Property="CollectionPath" String="Names" /></edm:Record></edm:Annotation></edm:Annotations>
    <edm:Annotations Target="Example.Product/Category"><edm:Annotation Term="Common.ValueList"><edm:Record Type="Common.ValueListType"><edm:PropertyValue Property="CollectionPath" String="Categories" /></edm:Record></edm:Annotation></edm:Annotations>
  </edm:Schema>
</edmx:Edmx>`

const v2ExternalAnnotationXml = `<?xml version="1.0"?>
<edmx:Edmx xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx" xmlns:edm="http://docs.oasis-open.org/odata/ns/edm">
  <edmx:Reference Uri="https://example.test/odata/vocabularies/common.xml"><edmx:Include Namespace="Org.OData.Common.V1" Alias="Common" /><edmx:IncludeAnnotations TermNamespace="Org.OData.Common.V1" /></edmx:Reference>
  <edmx:Reference Uri="https://example.test/odata/vocabularies/ui.xml"><edmx:Include Namespace="Org.OData.UI.V1" Alias="UI" /></edmx:Reference>
  <edm:Schema Namespace="Demo" Alias="Example">
    <edm:Annotations Target="Example.Product">
      <edm:Annotation Term="Common.Label" String="From external source" />
      <edm:Annotation Term="UI.Facets"><edm:Collection><edm:Record Type="UI.ReferenceFacet"><edm:PropertyValue Property="Label" String="General" /></edm:Record></edm:Collection></edm:Annotation>
    </edm:Annotations>
    <edm:Annotations Target="Example.Container/Products"><edm:Annotation Term="Common.Label" String="Products" /></edm:Annotations>
  </edm:Schema>
</edmx:Edmx>`

const v2LaterAnnotationXml = `<edmx:Edmx xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx" xmlns:edm="http://docs.oasis-open.org/odata/ns/edm">
  <edmx:Reference Uri="https://example.test/odata/vocabularies/common.xml"><edmx:Include Namespace="Org.OData.Common.V1" Alias="Common" /></edmx:Reference>
  <edm:Schema Namespace="Demo" Alias="Example"><edm:Annotations Target="Example.Product"><edm:Annotation Term="Common.Label" String="From later source" /></edm:Annotations></edm:Schema>
</edmx:Edmx>`

describe('sap OData V4 metadata paths', () => {
  it.each([
    ['/EMPLOYEES/0/ENTRYDATE', '/EMPLOYEES/ENTRYDATE'],
    ['/Foo/-1/bar', '/Foo/bar'],
    ['/EMPLOYEES(\'42\')/ENTRYDATE', '/EMPLOYEES/ENTRYDATE'],
    ['/Foo/123/bar(key=\'value\')/456', '/Foo/bar'],
    ['/Foo($uid=id-1-23)/bar', '/Foo/bar'],
    ['', ''],
    ['Foo(\'42\')', 'Foo'],
    ['(\'42\')', ''],
    ['(\'42\')/bar', 'bar'],
    ['42', ''],
    ['42/bar', 'bar'],
    ['-1/bar', 'bar'],
  ])('maps %s to %s', (dataPath, metaPath) => {
    expect(getODataV4MetaPath(dataPath)).toBe(metaPath)
  })

  it('exposes cached CSDL objects through the Vue-first V4 metadata model', async () => {
    const fetcher = vi.fn(async () => new Response(v4MetaModelMetadata, { headers: { 'content-type': 'application/xml' } }))
    const model = createODataV4Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher })
    const metaModel = model.getMetaModel()

    expect(model.getMetaModel()).toBe(metaModel)
    expect(metaModel.getObject('/Products/Name')).toBeUndefined()
    const property = await metaModel.requestObject<Record<string, unknown>>('/Products/Name')

    expect(property).toMatchObject({
      '$kind': 'Property',
      '$Type': 'Edm.String',
      '$MaxLength': 120,
      '@Org.OData.Core.V1.Description': 'Product display name',
      '@Org.OData.Core.V1.Computed': true,
    })
    expect(metaModel.getObject('/Products/Name')).toEqual(property)
    expect(await metaModel.requestObject('/$EntityContainer/Products')).toMatchObject({ $kind: 'EntitySet', $Type: 'Example.Product' })
    expect(await metaModel.requestObject('/Example.Product/ID')).toMatchObject({ $kind: 'Property', $Type: 'Edm.Int32', $Nullable: false })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('maps data contexts to metadata contexts and resolves relative property paths', async () => {
    const fetcher = vi.fn(async () => new Response(v4MetaModelMetadata, { headers: { 'content-type': 'application/xml' } }))
    const model = createODataV4Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher })
    const context = model.getMetaModel().getMetaContext('/Products(42)')

    expect(context.getPath()).toBe('/Products')
    expect(await context.requestObject<Record<string, unknown>>('Name')).toMatchObject({
      '$kind': 'Property',
      '@Org.OData.Core.V1.Description': 'Product display name',
    })
    expect(context.getObject('Name')).toMatchObject({ $Type: 'Edm.String' })
  })

  it('matches SAP V4 sync and async key-predicate APIs for encoded composite, complex, and enum keys', async () => {
    const fetcher = vi.fn(async () => new Response(v4KeyPredicateMetadata, { headers: { 'content-type': 'application/xml' } }))
    const model = createODataV4Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher })
    const entity = { Details: { Code: 'A/B & O\'Neil' }, ID: 7 }
    const annotatedKeyDetails: Record<string, unknown> = { Code: 'A' }
    Object.defineProperty(annotatedKeyDetails, 'Code@odata.type', { value: '#Example.Other' })

    expect(() => model.getKeyPredicate('/Products', entity)).toThrow('Result pending')
    await expect(model.requestKeyPredicate('/Products', entity)).resolves.toBe('(TenantKey=\'A%2FB%20%26%20O\'\'Neil\',ID=7)')
    expect(model.getKeyPredicate('/Products', entity)).toBe('(TenantKey=\'A%2FB%20%26%20O\'\'Neil\',ID=7)')
    await expect(model.requestKeyPredicate('/Products', { Details: { Code: 'A' } })).resolves.toBeUndefined()
    await expect(model.requestKeyPredicate('/Products', { Details: annotatedKeyDetails, ID: 7 })).resolves.toBeUndefined()
    await expect(model.requestKeyPredicate('/Priorities', { Priority: 'High' })).resolves.toBe('(Example.Priority\'High\')')
    await expect(model.requestKeyPredicate('/NoKeys', { Name: 'missing key' })).rejects.toThrow('has no key properties')
    expect(() => model.getKeyPredicate('Products', entity)).toThrow('absolute entity-set path')
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('requests canonical paths for persisted V4 entity-set contexts', async () => {
    const fetcher = vi.fn(async () => new Response(v4KeyPredicateMetadata, { headers: { 'content-type': 'application/xml' } }))
    const model = createODataV4Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher })
    const entity = { Details: { Code: 'A/B & O\'Neil' }, ID: 7 }
    const context = model.createContext('/Products(ID=7)', entity)
    const canonicalPath = '/Products(TenantKey=\'A%2FB%20%26%20O\'\'Neil\',ID=7)'

    await expect(context.requestCanonicalPath()).resolves.toBe(canonicalPath)
    await expect(model.requestCanonicalPath(context)).resolves.toBe(canonicalPath)
    expect(fetcher).toHaveBeenCalledTimes(1)

    const transient = model.createContext('/Products/$uid=1', { ID: 1 }, false, true)
    await expect(transient.requestCanonicalPath()).rejects.toThrow('No canonical path for transient entity')

    const synthetic = model.createContext('/Products/0', { ID: 1 }, false)
    await expect(synthetic.requestCanonicalPath()).rejects.toThrow('No canonical path for transient entity')

    const property = model.createContext('/Products(7)/Name', { ID: 7 })
    await expect(property.requestCanonicalPath()).rejects.toThrow('does not point to a root entity-set entity')

    const foreignModel = createODataV4Model({ serviceUrl: 'https://example.test/other' })
    const foreignContext = foreignModel.createContext('/Products(7)', entity)
    expect(() => model.requestCanonicalPath(foreignContext)).toThrow('belongs to this OData V4 model')

    const v2 = createODataV2Model({ serviceUrl: 'https://example.test/odata' })
    await expect(v2.createContext('/Products(7)', { ID: 7 }).requestCanonicalPath()).rejects.toThrow('only supported by OData V4 entity contexts')
  })

  it('resolves canonical paths through navigation bindings and contained collections', async () => {
    const fetcher = vi.fn(async () => new Response(v4CanonicalNavigationMetadata, { headers: { 'content-type': 'application/xml' } }))
    const model = createODataV4Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher })

    await expect(model.createContext('/Products(0)/Category', { ID: 3 }).requestCanonicalPath()).resolves.toBe('/Categories(3)')
    await expect(model.createContext('/Orders(1)/Items/0', { ID: 5 }).requestCanonicalPath()).resolves.toBe('/Orders(1)/Items(5)')
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
})

describe('vue OData models', () => {
  it('exposes SAP model identity and materialized list contexts', async () => {
    const v2 = createODataV2Model({ serviceUrl: 'https://example.test/odata', defaultCountMode: ODataV2CountModes.None })
    const v4 = createODataV4Model({ serviceUrl: 'https://example.test/odata' })
    const readV4 = vi.spyOn(v4, 'readList').mockResolvedValue({ items: [{ ID: 1 }, { ID: 2 }] })
    const binding = v4.bindList('/Products', { pageSize: 2 })

    expect(v2.isA('sap.ui.model.odata.v2.ODataModel')).toBe(true)
    expect(v2.isA('sap.ui.model.odata.v4.ODataModel')).toBe(false)
    expect(v4.isA('sap.ui.model.odata.v4.ODataModel')).toBe(true)
    expect(v4.isA('sap.ui.model.odata.ODataModel')).toBe(false)

    const contexts = await binding.requestContexts(0, 2)
    expect(readV4).toHaveBeenCalledOnce()
    expect(binding.getAllCurrentContexts()).toEqual(contexts)
    binding.destroy()
  })

  it('uses the SAP OData V4 model and update group defaults', () => {
    const defaultModel = createODataV4Model({ serviceUrl: 'https://example.test/odata' })
    expect(defaultModel.getGroupId()).toBe('$auto')
    expect(defaultModel.getUpdateGroupId()).toBe('$auto')

    const directReadModel = createODataV4Model({ serviceUrl: 'https://example.test/odata', groupId: '$direct' })
    expect(directReadModel.getGroupId()).toBe('$direct')
    expect(directReadModel.getUpdateGroupId()).toBe('$direct')

    const explicitUpdateModel = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      groupId: '$direct',
      updateGroupId: 'updates',
    })
    expect(explicitUpdateModel.getGroupId()).toBe('$direct')
    expect(explicitUpdateModel.getUpdateGroupId()).toBe('updates')
    expect(() => createODataV4Model({ serviceUrl: 'https://example.test/odata', groupId: 'updates' as '$auto' })).toThrow('Group ID must be \'$auto\' or \'$direct\'')
  })

  it('uses the SAP model size limit for default V2 and V4 list ranges', async () => {
    const v2 = createODataV2Model({ serviceUrl: 'https://example.test/odata', defaultCountMode: ODataV2CountModes.None })
    const readV2 = vi.spyOn(v2, 'readList').mockResolvedValue({ items: [] })
    const v2Binding = v2.bindList('/Products', { countMode: ODataV2CountModes.None })

    await v2Binding.requestContexts()
    expect(readV2.mock.calls[0]?.[2]).toBe(100)
    expect(v2.setSizeLimit(3)).toBeUndefined()
    await v2Binding.requestContexts()
    expect(readV2.mock.calls[1]?.[2]).toBe(3)
    await v2Binding.refresh()
    expect(readV2.mock.calls[2]?.[2]).toBe(3)

    const explicitV2Binding = v2.bindList('/Categories', { pageSize: 5, countMode: ODataV2CountModes.None })
    await explicitV2Binding.requestContexts()
    expect(readV2.mock.calls[3]?.[2]).toBe(5)

    const v4 = createODataV4Model({ serviceUrl: 'https://example.test/odata' })
    const readV4 = vi.spyOn(v4, 'readList').mockResolvedValue({ items: [] })
    const v4Binding = v4.bindList('/Products')

    await v4Binding.requestContexts()
    expect(readV4.mock.calls[0]?.[2]).toBe(100)
    v4.setSizeLimit(2)
    await v4Binding.requestContexts()
    expect(readV4.mock.calls[1]?.[2]).toBe(2)
    await v4Binding.refresh()
    expect(readV4.mock.calls[2]?.[2]).toBe(2)

    const explicitV4Binding = v4.bindList('/Categories', { pageSize: 4 })
    await explicitV4Binding.requestContexts()
    expect(readV4.mock.calls[3]?.[2]).toBe(4)

    const listScope = effectScope()
    const list = listScope.run(() => useODataList(v4, '/Widgets'))!
    await list.ready
    expect(readV4.mock.calls[4]?.[2]).toBe(2)
    listScope.stop()

    v2Binding.destroy()
    explicitV2Binding.destroy()
    v4Binding.destroy()
    explicitV4Binding.destroy()
  })

  it.each(['2.0', '4.0'] as const)('emits UI5 ListBinding request and change events for OData %s', async (version) => {
    const model = version === '2.0'
      ? createODataV2Model({ serviceUrl: 'https://example.test/odata', defaultCountMode: ODataV2CountModes.None })
      : createODataV4Model({ serviceUrl: 'https://example.test/odata' })
    const readList = vi.spyOn(model, 'readList')
      .mockResolvedValueOnce({ items: [{ ID: 1, Name: 'Product 1' }] })
      .mockRejectedValueOnce(new Error('List request failed'))
    const binding = model.bindList('/Products', { countMode: ODataV2CountModes.None, pageSize: 1 })
    const events: string[] = []
    let receivedError: Error | undefined
    let receivedData: unknown

    binding.attachDataRequested((event) => {
      expect(event.getSource()).toBe(binding)
      events.push(event.getId())
    })
    binding.attachChange((event) => {
      expect(event.getParameter('reason')).toBe('Change')
      events.push(event.getId())
    })
    binding.attachDataReceived((event) => {
      receivedError = event.getParameter<Error>('error')
      receivedData = event.getParameter('data')
      events.push(receivedError ? 'dataReceived:error' : 'dataReceived:data')
    })

    try {
      await binding.requestContexts(0, 1)
      expect(events).toEqual(['dataRequested', 'change', 'dataReceived:data'])
      expect(receivedData).toEqual(version === '4.0' ? {} : { items: [{ ID: 1, Name: 'Product 1' }] })
      expect(binding.loading.value).toBe(false)

      await expect(binding.refresh()).rejects.toThrow('List request failed')
      const failedReceivedEvent = version === '2.0' ? 'dataReceived:data' : 'dataReceived:error'
      expect(events).toEqual([
        'dataRequested',
        'change',
        'dataReceived:data',
        'change',
        'dataRequested',
        failedReceivedEvent,
      ])
      expect(receivedError?.message).toBe(version === '4.0' ? 'List request failed' : undefined)
      expect(binding.error.value?.message).toBe('List request failed')
      expect(binding.loading.value).toBe(false)
      expect(readList).toHaveBeenCalledTimes(2)
    }
    finally {
      binding.destroy()
    }
  })

  it.each(['2.0', '4.0'] as const)('uses the SAP dataReceived payload for OData %s list bindings', async (version) => {
    const responsePayload = version === '2.0'
      ? { d: { results: [{ ID: 1, Name: 'Product 1', __metadata: { uri: 'https://example.test/odata/Products(1)', type: 'Demo.Product' } }] } }
      : { value: [{ '@odata.id': 'https://example.test/odata/Products(ID=1)', 'ID': 1, 'Name': 'Product 1' }] }
    const model = version === '2.0'
      ? createODataV2Model({ serviceUrl: 'https://example.test/odata', defaultCountMode: ODataV2CountModes.None, fetch: async () => jsonResponse(responsePayload) })
      : createODataV4Model({ serviceUrl: 'https://example.test/odata', fetch: async () => jsonResponse(responsePayload) })
    const binding = model.bindList('/Products', { countMode: ODataV2CountModes.None, pageSize: 1 })
    let receivedData: unknown
    binding.attachDataReceived((event) => {
      receivedData = event.getParameter('data')
    })

    try {
      await binding.requestContexts(0, 1)
      expect(receivedData).toEqual(version === '2.0' ? responsePayload : {})
    }
    finally {
      binding.destroy()
    }
  })

  it('coalesces V2 list request events until all overlapping reads settle', async () => {
    const model = createODataV2Model({ serviceUrl: 'https://example.test/odata', defaultCountMode: ODataV2CountModes.None })
    const releaseReads = new Map<number, () => void>()
    vi.spyOn(model, 'readList').mockImplementation((_path, start) => new Promise((resolve) => {
      releaseReads.set(start, () => resolve({ items: [{ ID: start, Name: `Product ${start}` }] }))
    }))
    const binding = model.bindList('/Products', { countMode: ODataV2CountModes.None, pageSize: 1 })
    const events: string[] = []
    binding.attachDataRequested(() => events.push('dataRequested'))
    binding.attachDataReceived(() => events.push('dataReceived'))

    try {
      const first = binding.requestContexts(0, 1)
      const second = binding.requestContexts(2, 1)
      await vi.waitFor(() => expect(releaseReads.size).toBe(2))
      expect(events).toEqual(['dataRequested'])

      releaseReads.get(0)?.()
      await vi.waitFor(() => expect(binding.loading.value).toBe(true))
      expect(events).toEqual(['dataRequested'])

      releaseReads.get(2)?.()
      await Promise.all([first, second])
      expect(events).toEqual(['dataRequested', 'dataReceived'])
      expect(binding.loading.value).toBe(false)
    }
    finally {
      for (const release of releaseReads.values())
        release()
      binding.destroy()
    }
  })

  it('exposes the SAP OData V4 unpaged list download URL APIs', async () => {
    const v4 = createODataV4Model({ serviceUrl: 'https://example.test/odata/?sap-client=100' })
    const binding = v4.bindList('/Products', {
      pageSize: 25,
      $select: ['ID', 'Name'],
      $expand: 'Category',
      $filter: 'Active eq true',
      $orderby: 'Name desc',
      $count: true,
    })

    const downloadUrl = new URL(binding.getDownloadUrl())
    expect(downloadUrl.origin).toBe('https://example.test')
    expect(downloadUrl.pathname).toBe('/odata/Products')
    expect(downloadUrl.searchParams.get('sap-client')).toBe('100')
    expect(downloadUrl.searchParams.get('$select')).toBe('ID,Name')
    expect(downloadUrl.searchParams.get('$expand')).toBe('Category')
    expect(downloadUrl.searchParams.get('$filter')).toBe('Active eq true')
    expect(downloadUrl.searchParams.get('$orderby')).toBe('Name desc')
    expect(downloadUrl.searchParams.get('$count')).toBe('true')
    expect(downloadUrl.searchParams.has('$skip')).toBe(false)
    expect(downloadUrl.searchParams.has('$top')).toBe(false)
    await expect(binding.requestDownloadUrl()).resolves.toBe(downloadUrl.href)

    const v2 = createODataV2Model({ serviceUrl: 'https://example.test/odata', defaultCountMode: ODataV2CountModes.None })
    const v2Binding = v2.bindList('/Products', { countMode: ODataV2CountModes.None })
    expect(() => v2Binding.getDownloadUrl()).toThrow('only supported by OData V4 list bindings')
    await expect(v2Binding.requestDownloadUrl()).rejects.toThrow('only supported by OData V4 list bindings')

    binding.destroy()
    v2Binding.destroy()
  })

  it('applies SAP OData V4 group aggregation through $apply and reloads the list', async () => {
    const fetcher = vi.fn(async (_input: RequestInfo | URL) => jsonResponse({ value: [] }))
    const v4 = createODataV4Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher })
    const binding = v4.bindList('/Products', { pageSize: 8 })
    expect(binding.supportsAggregation).toBe(true)

    await binding.requestContexts()
    expect(new URL(String(fetcher.mock.calls[0]![0])).searchParams.get('$apply')).toBeNull()

    await binding.setAggregation({
      group: { Category: { additionally: ['CategoryText'] }, Region: {} },
      groupLevels: ['Region'],
      aggregate: {
        TotalAmount: { name: 'Amount', with: 'sum' },
        SalesAmount: { unit: 'Currency' },
      },
    })

    const aggregation = binding.getAggregation()
    expect(aggregation).toEqual({
      group: { Category: { additionally: ['CategoryText'] }, Region: {} },
      groupLevels: ['Region'],
      aggregate: {
        TotalAmount: { name: 'Amount', with: 'sum' },
        SalesAmount: { unit: 'Currency' },
      },
    })
    expect(aggregation).not.toBe(binding.parameters.$$aggregation)
    const requestUrl = new URL(String(fetcher.mock.calls[1]![0]))
    expect(requestUrl.searchParams.get('$apply')).toBe('groupby((Region),aggregate(SalesAmount,Currency,Amount with sum as TotalAmount))')
    expect(requestUrl.searchParams.get('$skip')).toBe('0')
    expect(requestUrl.searchParams.get('$top')).toBe('8')

    await binding.setAggregation({ group: { Region: {} }, aggregate: { SalesAmount: { unit: 'Currency' } } })
    expect(new URL(String(fetcher.mock.calls[2]![0])).searchParams.get('$apply')).toBe('groupby((Region),aggregate(SalesAmount,Currency))')

    await binding.changeParameters({ $search: '"North"' })
    const searched = new URL(String(fetcher.mock.calls[3]![0]))
    expect(searched.searchParams.get('$apply')).toBe('search("North")/groupby((Region),aggregate(SalesAmount,Currency))')
    expect(searched.searchParams.has('$search')).toBe(false)

    await binding.setAggregation(undefined)
    const ungrouped = new URL(String(fetcher.mock.calls[4]![0]))
    expect(ungrouped.searchParams.get('$apply')).toBeNull()
    expect(ungrouped.searchParams.get('$search')).toBe('"North"')
    binding.destroy()

    const v2 = createODataV2Model({ serviceUrl: 'https://example.test/odata' })
    const v2Binding = v2.bindList('/Products')
    expect(v2Binding.supportsAggregation).toBe(false)
    expect(() => v2Binding.setAggregation({ group: { Category: {} } })).toThrow('only supported by OData V4 list bindings')
  })

  it('loads OData V4 aggregation children on context expand and retains them on collapse', async () => {
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input))
      if (url.searchParams.has('$filter')) {
        return jsonResponse({
          '@odata.count': 1,
          'value': [{ Region: 'North', Category: 'Hardware', TotalAmount: 35 }],
        })
      }
      return jsonResponse({
        '@odata.count': 2,
        'value': [
          { Region: 'North', TotalAmount: 35 },
          { Region: 'South', TotalAmount: 12 },
        ],
      })
    })
    const model = createODataV4Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher })
    const binding = model.bindList('/Products', { pageSize: 8 })

    await binding.setAggregation({
      group: { Region: {}, Category: {} },
      groupLevels: ['Region'],
      aggregate: { TotalAmount: { name: 'Amount', with: 'sum' } },
    })

    const north = binding.contexts.value[0]!
    expect(north.getProperty('@$ui5.node.level')).toBe(1)
    expect(north.isExpanded()).toBe(false)
    expect(new URL(String(fetcher.mock.calls[0]![0])).searchParams.get('$apply'))
      .toBe('groupby((Region),aggregate(Amount with sum as TotalAmount))')

    const expansionEvents: string[] = []
    binding.attachDataRequested(() => expansionEvents.push('dataRequested'))
    binding.attachDataReceived(() => expansionEvents.push('dataReceived'))
    binding.attachChange(() => expansionEvents.push('change'))
    await north.expand()
    expect(expansionEvents).toEqual(['dataRequested', 'change', 'dataReceived'])
    expect(north.isExpanded()).toBe(true)
    expect(binding.contexts.value.map(context => context?.getProperty('Category') ?? context?.getProperty('Region')))
      .toEqual(['North', 'Hardware', 'South'])
    const childUrl = new URL(String(fetcher.mock.calls[1]![0]))
    expect(childUrl.searchParams.get('$filter')).toBe('(Region eq \'North\')')
    expect(childUrl.searchParams.get('$apply'))
      .toBe('groupby((Region,Category),aggregate(Amount with sum as TotalAmount))')
    expect(binding.length.value).toBe(3)

    await north.collapse()
    expect(north.isExpanded()).toBe(false)
    expect(binding.contexts.value.map(context => context?.getProperty('Region'))).toEqual(['North', 'South'])
    await north.expand()
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(binding.contexts.value).toHaveLength(3)
    binding.destroy()
  })

  it('loads later pages for an expanded OData V4 aggregation group', async () => {
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input))
      if (url.searchParams.has('$skiptoken')) {
        return jsonResponse({
          '@odata.count': 3,
          'value': [{ Region: 'North', Category: 'Software', TotalAmount: 9 }],
        })
      }
      if (url.searchParams.has('$filter')) {
        return jsonResponse({
          '@odata.count': 3,
          '@odata.nextLink': 'https://example.test/odata/Products?$skiptoken=children-2',
          'value': [
            { Region: 'North', Category: 'Hardware', TotalAmount: 35 },
            { Region: 'North', Category: 'Services', TotalAmount: 15 },
          ],
        })
      }
      return jsonResponse({ '@odata.count': 1, 'value': [{ Region: 'North', TotalAmount: 50 }] })
    })
    const model = createODataV4Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher })
    const binding = model.bindList('/Products', { pageSize: 2 })

    await binding.setAggregation({
      group: { Region: {}, Category: {} },
      groupLevels: ['Region'],
      aggregate: { TotalAmount: { name: 'Amount', with: 'sum' } },
    })
    await binding.contexts.value[0]!.expand()
    expect(binding.contexts.value).toHaveLength(4)
    const thirdChild = await binding.requestContexts(3, 1)
    expect(thirdChild[0]?.getProperty('Category')).toBe('Software')
    expect(binding.contexts.value).toHaveLength(4)
    expect(fetcher).toHaveBeenCalledTimes(3)
    expect(String(fetcher.mock.calls[2]![0])).toContain('$skiptoken=children-2')
    binding.destroy()
  })

  it('follows OData V4 aggregation root continuation links for requested rows', async () => {
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input))
      if (url.searchParams.has('$skiptoken')) {
        return jsonResponse({
          '@odata.count': 3,
          'value': [{ Region: 'East', TotalAmount: 7 }],
        })
      }
      return jsonResponse({
        '@odata.count': 3,
        '@odata.nextLink': 'https://example.test/odata/Products?$skiptoken=root-2',
        'value': [
          { Region: 'North', TotalAmount: 35 },
          { Region: 'South', TotalAmount: 12 },
        ],
      })
    })
    const model = createODataV4Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher })
    const binding = model.bindList('/Products', { pageSize: 2 })

    await binding.setAggregation({
      group: { Region: {} },
      groupLevels: ['Region'],
      aggregate: { TotalAmount: { name: 'Amount', with: 'sum' } },
    })
    const lastRoot = await binding.requestContexts(2, 1)
    expect(lastRoot[0]?.getProperty('Region')).toBe('East')
    expect(String(fetcher.mock.calls[1]![0])).toContain('$skiptoken=root-2')
    expect(binding.contexts.value.map(context => context?.getProperty('Region'))).toEqual(['North', 'South', 'East'])
    binding.destroy()
  })

  it('expands OData V4 aggregation across multiple group levels', async () => {
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input))
      const filter = url.searchParams.get('$filter') ?? ''
      if (filter.includes('Category')) {
        return jsonResponse({
          '@odata.count': 1,
          'value': [{ Region: 'North', Category: 'Hardware', Product: 'Keyboard', TotalAmount: 35 }],
        })
      }
      if (filter) {
        return jsonResponse({
          '@odata.count': 1,
          'value': [{ Region: 'North', Category: 'Hardware', TotalAmount: 35 }],
        })
      }
      return jsonResponse({
        '@odata.count': 1,
        'value': [{ Region: 'North', TotalAmount: 35 }],
      })
    })
    const model = createODataV4Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher })
    const binding = model.bindList('/Products')

    await binding.setAggregation({
      group: { Region: {}, Category: {}, Product: {} },
      groupLevels: ['Region', 'Category'],
      aggregate: { TotalAmount: { name: 'Amount', with: 'sum' } },
    })
    const region = binding.contexts.value[0]!
    await region.expand()
    const category = binding.contexts.value[1]!
    expect(category.getProperty('Category')).toBe('Hardware')
    expect(category.getProperty('@$ui5.node.level')).toBe(2)
    expect(category.isExpanded()).toBe(false)

    await category.expand()
    expect(binding.contexts.value.map(context => context?.getProperty('Product') ?? context?.getProperty('Category') ?? context?.getProperty('Region')))
      .toEqual(['North', 'Hardware', 'Keyboard'])
    expect(fetcher).toHaveBeenCalledTimes(3)
    const productRequest = new URL(String(fetcher.mock.calls[2]![0]))
    expect(productRequest.searchParams.get('$filter')).toContain(`Category eq 'Hardware'`)
    expect(productRequest.searchParams.get('$apply'))
      .toBe('groupby((Region,Category,Product),aggregate(Amount with sum as TotalAmount))')
    binding.destroy()
  })

  it('rechecks active OData bindings after cached entities are mutated in place', async () => {
    const fetcher = vi.fn(async () => jsonResponse({ d: { results: [{ ID: 1, Name: 'Before' }] } }))
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      defaultCountMode: ODataV2CountModes.None,
      fetch: fetcher,
    })
    const scope = effectScope()
    const list = scope.run(() => useODataList(model, '/Products', { pageSize: 1 }))!
    await list.ready

    const context = list.contexts.value[0]!
    const name = computed(() => context.getProperty<string>('Name'))
    let notifications = 0
    const stopWatching = watchEffect(() => {
      void context.object.value
      notifications++
    }, { flush: 'sync' })

    expect(name.value).toBe('Before')
    const initialNotifications = notifications
    context.object.value.Name = 'Changed externally'
    expect(name.value).toBe('Before')

    model.updateBindings()
    expect(name.value).toBe('Changed externally')
    expect(notifications).toBe(initialNotifications + 1)

    model.updateBindings()
    expect(notifications).toBe(initialNotifications + 1)
    model.updateBindings(true)
    expect(notifications).toBe(initialNotifications + 2)
    expect(fetcher).toHaveBeenCalledTimes(1)

    stopWatching()
    scope.stop()
  })

  it('exposes SAP service URL and model path-resolution APIs for V2 and V4', () => {
    const v2 = createODataV2Model({ serviceUrl: 'https://example.test/odata?sap-client=100' })
    const v2Context = new ODataContext('/Products(1)', { Name: 'Monitor' })
    expect(v2.getServiceUrl()).toBe('https://example.test/odata')
    expect(v2.resolve('/Products(2)', v2Context)).toBe('/Products(2)')
    expect(v2.resolve('Name', v2Context)).toBe('/Products(1)/Name')
    expect(v2.resolve('', v2Context)).toBe('/Products(1)')
    expect(v2.resolve('Name')).toBeUndefined()
    expect(v2.resolve('/Products(1)/', v2Context)).toBe('/Products(1)')

    const v4 = createODataV4Model({ serviceUrl: 'https://example.test/odata?sap-client=100' })
    const v4Context = new ODataContext('/Products(2)', { Name: 'Keyboard' })
    expect(v4.getServiceUrl()).toBe('https://example.test/odata/')
    expect(v4.getODataVersion()).toBe('4.0')
    expect(v4.resolve('Name', v4Context)).toBe('/Products(2)/Name')
    expect(v4.resolve('/Products(3)', v4Context)).toBe('/Products(3)')
    expect(v4.resolve('Products')).toBeUndefined()
  })

  it('returns V2 binding contexts from the active cache without requesting missing data', async () => {
    const fetcher = vi.fn(async () => jsonResponse({ d: { results: [
      { ID: 1, Name: 'Cached', __metadata: { uri: 'Products(1)', type: 'Demo.Product' } },
    ] } }))
    const model = createODataV2Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher })
    const binding = model.bindList('/Products', { pageSize: 1, countMode: ODataV2CountModes.None })
    const [context] = await binding.requestContexts(0, 1)
    const callback = vi.fn()

    expect(model.createBindingContext('/Products(1)')).toBe(context)
    expect(model.createBindingContext('/Products(2)')).toBeUndefined()
    expect(model.createBindingContext('/Products(1)', callback)).toBe(context)
    expect(callback).toHaveBeenCalledTimes(1)
    expect(callback).toHaveBeenCalledWith(context)
    expect(fetcher).toHaveBeenCalledTimes(1)

    binding.destroy()
  })

  it('loads V2 binding contexts with SAP query parameters and updates preliminary contexts', async () => {
    let requestedUrl: URL | undefined
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async (input) => {
        requestedUrl = new URL(input.toString())
        return jsonResponse({ d: {
          ID: 2,
          Name: 'Loaded',
          ToItems: [{ ID: 20 }],
          __metadata: { uri: 'Products(2)', type: 'Demo.Product' },
        } })
      },
    })
    let complete!: (context: ODataContext | null) => void
    const loaded = new Promise<ODataContext | null>(resolve => complete = resolve)
    const preliminary = model.createBindingContext('/Products(2)', {
      select: 'ID,Name',
      expand: 'ToItems',
      custom: { locale: 'en' },
      createPreliminaryContext: true,
    }, complete)

    expect(preliminary).toBeInstanceOf(ODataContext)
    expect(preliminary?.getObject()).toEqual({})
    const context = await loaded

    expect(context).toBe(preliminary)
    expect(context?.getPath()).toBe('/Products(2)')
    expect(context?.getObject()).toMatchObject({ ID: 2, Name: 'Loaded', ToItems: [{ ID: 20 }] })
    expect(requestedUrl?.pathname).toBe('/odata/Products(2)')
    expect(requestedUrl?.searchParams.get('$select')).toBe('ID,Name')
    expect(requestedUrl?.searchParams.get('$expand')).toBe('ToItems')
    expect(requestedUrl?.searchParams.get('locale')).toBe('en')
    expect(model.createBindingContext('/Products(2)')).toBe(context)
  })

  it('resolves relative V2 binding-context callback arguments and reports failed reads as null', async () => {
    const requests: URL[] = []
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async (input) => {
        const url = new URL(input.toString())
        requests.push(url)
        if (url.pathname.endsWith('/Orders(1)/Items'))
          return jsonResponse({ d: { ID: 3, Name: 'Child', __metadata: { uri: 'Items(3)', type: 'Demo.Item' } } })
        return new Response(JSON.stringify({ error: { message: { value: 'Not found' } } }), {
          status: 404,
          headers: { 'content-type': 'application/json' },
        })
      },
    })
    const parent = new ODataContext('/Orders(1)', { ID: 1 })
    let childResult: ODataContext | null | undefined
    const childReady = new Promise<void>((resolve) => {
      model.createBindingContext('Items', parent, { select: 'ID,Name' }, (context) => {
        childResult = context
        resolve()
      }, true)
    })
    await childReady
    expect(requests[0]?.pathname).toBe('/odata/Orders(1)/Items')
    expect(requests[0]?.searchParams.get('$select')).toBe('ID,Name')
    expect(childResult?.getObject()).toMatchObject({ ID: 3, Name: 'Child' })

    let missing: ODataContext | null | undefined
    const missingReady = new Promise<void>((resolve) => {
      model.createBindingContext('/Products(404)', (context) => {
        missing = context
        resolve()
      })
    })
    await missingReady
    expect(missing).toBeNull()
  })

  it('retries V2 503 responses after the Retry-After handler resolves', async () => {
    let allowRetry!: () => void
    const retryGate = new Promise<void>(resolve => allowRetry = resolve)
    const fetcher = vi.fn(async () => {
      if (fetcher.mock.calls.length === 1) {
        return new Response(JSON.stringify({ error: { message: { value: 'Service is busy' } } }), {
          status: 503,
          statusText: 'Service Unavailable',
          headers: { 'content-type': 'application/json', 'retry-after': '10' },
        })
      }
      return jsonResponse({ d: { ID: 1, Name: 'Ready' } })
    })
    const model = createODataV2Model({ serviceUrl: 'https://example.test/odata', useBatch: false, fetch: fetcher })
    const requestSent = vi.fn()
    const requestCompleted = vi.fn()
    const requestFailed = vi.fn()
    model.attachRequestSent(requestSent)
    model.attachRequestCompleted(requestCompleted)
    model.attachRequestFailed(requestFailed)
    const startedAt = Date.now()
    const retryHandler = vi.fn(async (error: Error & { retryAfter: Date }) => {
      expect(error.message).toBe('Service is busy')
      expect(error.retryAfter).toBeInstanceOf(Date)
      expect(error.retryAfter.getTime()).toBeGreaterThanOrEqual(startedAt + 9_000)
      await retryGate
    })
    model.setRetryAfterHandler(retryHandler)

    const request = model.read<{ ID: number, Name: string }>('/Products(1)', undefined, { groupId: '$direct' })
    await vi.waitFor(() => expect(retryHandler).toHaveBeenCalledTimes(1))
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(model.hasPendingRequests()).toBe(true)

    allowRetry()
    await expect(request).resolves.toEqual({ ID: 1, Name: 'Ready' })
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(requestSent).toHaveBeenCalledTimes(2)
    expect(requestCompleted).toHaveBeenCalledTimes(1)
    expect(requestFailed).not.toHaveBeenCalled()
    expect(model.hasPendingRequests()).toBe(false)
  })

  it('does not retry an aborted V2 request after its Retry-After wait resolves', async () => {
    let allowRetry!: () => void
    const retryGate = new Promise<void>(resolve => allowRetry = resolve)
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ error: { message: { value: 'Service is busy' } } }), {
      status: 503,
      statusText: 'Service Unavailable',
      headers: { 'content-type': 'application/json', 'retry-after': '1' },
    }))
    const model = createODataV2Model({ serviceUrl: 'https://example.test/odata', useBatch: false, fetch: fetcher })
    const controller = new AbortController()
    const retryHandler = vi.fn(async () => await retryGate)
    model.setRetryAfterHandler(retryHandler)

    const request = model.read('/Products(1)', undefined, { groupId: '$direct', signal: controller.signal })
    await vi.waitFor(() => expect(retryHandler).toHaveBeenCalledTimes(1))
    controller.abort()
    allowRetry()

    await expect(request).rejects.toMatchObject({ name: 'AbortError' })
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(model.hasPendingRequests()).toBe(false)
  })

  it('shares one V2 Retry-After handler promise across concurrent 503 requests', async () => {
    let allowRetry!: () => void
    const retryGate = new Promise<void>(resolve => allowRetry = resolve)
    const fetcher = vi.fn(async (input) => {
      const url = new URL(input.toString())
      if (fetcher.mock.calls.length <= 2) {
        return new Response(JSON.stringify({ error: { message: { value: 'Temporarily unavailable' } } }), {
          status: 503,
          headers: { 'content-type': 'application/json', 'retry-after': '1' },
        })
      }
      return jsonResponse({ d: { ID: url.pathname.endsWith('(1)') ? 1 : 2 } })
    })
    const model = createODataV2Model({ serviceUrl: 'https://example.test/odata', useBatch: false, fetch: fetcher })
    const retryHandler = vi.fn(async () => await retryGate)
    model.setRetryAfterHandler(retryHandler)

    const first = model.read<{ ID: number }>('/Products(1)', undefined, { groupId: '$direct' })
    const second = model.read<{ ID: number }>('/Products(2)', undefined, { groupId: '$direct' })
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2))
    await vi.waitFor(() => expect(retryHandler).toHaveBeenCalledTimes(1))
    allowRetry()

    await expect(Promise.all([first, second])).resolves.toEqual([{ ID: 1 }, { ID: 2 }])
    expect(fetcher).toHaveBeenCalledTimes(4)
    expect(retryHandler).toHaveBeenCalledTimes(1)
  })

  it('passes through the original V2 503 response when Retry-After handling rejects', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ error: { message: { value: 'Maintenance' } } }), {
      status: 503,
      statusText: 'Service Unavailable',
      headers: { 'content-type': 'application/json', 'retry-after': 'Wed, 21 Oct 2030 07:28:00 GMT' },
    }))
    const model = createODataV2Model({ serviceUrl: 'https://example.test/odata', useBatch: false, fetch: fetcher })
    let retryAfterDate: Date | undefined
    const retryHandler = vi.fn(async (error: Error & { retryAfter: Date }) => {
      retryAfterDate = error.retryAfter
      throw new Error('operator declined retry')
    })
    model.setRetryAfterHandler(retryHandler)

    await expect(model.read('/Products(1)', undefined, { groupId: '$direct' }))
      .rejects
      .toMatchObject({ message: 'Maintenance', status: 503, statusText: 'Service Unavailable' })
    expect(retryHandler).toHaveBeenCalledTimes(1)
    expect(retryAfterDate?.toISOString()).toBe('2030-10-21T07:28:00.000Z')
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('retries V4 503 responses after the Retry-After handler resolves', async () => {
    let allowRetry!: () => void
    const retryGate = new Promise<void>(resolve => allowRetry = resolve)
    const fetcher = vi.fn(async () => {
      if (fetcher.mock.calls.length === 1) {
        return new Response(JSON.stringify({ error: { code: 'Busy', message: 'Service is busy' } }), {
          status: 503,
          statusText: 'Service Unavailable',
          headers: { 'content-type': 'application/json; charset=utf-8', 'retry-after': '10' },
        })
      }
      return jsonResponse({ '@odata.context': 'https://example.test/odata/$metadata#Products/$entity', 'ID': 1, 'Name': 'Ready' })
    })
    const model = createODataV4Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher })
    const startedAt = Date.now()
    const retryHandler = vi.fn(async (error: Error & { retryAfter: Date, status: number, requestUrl: string, resourcePath: string, error?: unknown }) => {
      expect(error.message).toBe('Service is busy')
      expect(error.retryAfter).toBeInstanceOf(Date)
      expect(error.retryAfter.getTime()).toBeGreaterThanOrEqual(startedAt + 9_000)
      expect(error.status).toBe(503)
      expect(error.requestUrl).toBe('https://example.test/odata/Products(1)')
      expect(error.resourcePath).toBe('Products(1)')
      expect(error.error).toEqual({ code: 'Busy', message: 'Service is busy' })
      await retryGate
    })
    model.setRetryAfterHandler(retryHandler)

    const request = model.read<{ ID: number, Name: string }>('/Products(1)', undefined, { groupId: '$direct' })
    await vi.waitFor(() => expect(retryHandler).toHaveBeenCalledTimes(1))
    expect(fetcher).toHaveBeenCalledTimes(1)

    allowRetry()
    await expect(request).resolves.toMatchObject({ ID: 1, Name: 'Ready' })
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('does not retry an aborted V4 request after its Retry-After wait resolves', async () => {
    let allowRetry!: () => void
    const retryGate = new Promise<void>(resolve => allowRetry = resolve)
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ error: { code: 'Busy', message: 'Service is busy' } }), {
      status: 503,
      statusText: 'Service Unavailable',
      headers: { 'content-type': 'application/json', 'retry-after': '1' },
    }))
    const model = createODataV4Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher })
    const controller = new AbortController()
    const retryHandler = vi.fn(async () => await retryGate)
    model.setRetryAfterHandler(retryHandler)

    const request = model.read('/Products(1)', undefined, { groupId: '$direct', signal: controller.signal })
    await vi.waitFor(() => expect(retryHandler).toHaveBeenCalledTimes(1))
    controller.abort()
    allowRetry()

    await expect(request).rejects.toMatchObject({ name: 'AbortError' })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('shares one V4 Retry-After promise across concurrent requests', async () => {
    let allowRetry!: () => void
    const retryGate = new Promise<void>(resolve => allowRetry = resolve)
    const fetcher = vi.fn(async (input) => {
      const url = new URL(input.toString())
      if (fetcher.mock.calls.length <= 2) {
        return new Response(JSON.stringify({ error: { code: 'Busy', message: 'Temporarily unavailable' } }), {
          status: 503,
          headers: { 'content-type': 'application/json', 'retry-after': '1' },
        })
      }
      return jsonResponse({ ID: url.pathname.endsWith('(1)') ? 1 : 2 })
    })
    const model = createODataV4Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher })
    const retryHandler = vi.fn(async () => await retryGate)
    model.setRetryAfterHandler(retryHandler)

    const first = model.read<{ ID: number }>('/Products(1)', undefined, { groupId: '$direct' })
    const second = model.read<{ ID: number }>('/Products(2)', undefined, { groupId: '$direct' })
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2))
    await vi.waitFor(() => expect(retryHandler).toHaveBeenCalledTimes(1))
    allowRetry()

    await expect(Promise.all([first, second])).resolves.toEqual([{ ID: 1 }, { ID: 2 }])
    expect(fetcher).toHaveBeenCalledTimes(4)
    expect(retryHandler).toHaveBeenCalledTimes(1)
  })

  it('rejects V4 Retry-After requests with the handler rejection reason without retrying', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ error: { code: 'Busy', message: 'Service is busy' } }), {
      status: 503,
      statusText: 'Service Unavailable',
      headers: { 'content-type': 'application/json', 'retry-after': 'Wed, 21 Oct 2030 07:28:00 GMT' },
    }))
    const model = createODataV4Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher })
    const reason = new Error('operator declined retry')
    const retryHandler = vi.fn(async () => {
      throw reason
    })
    model.setRetryAfterHandler(retryHandler)

    await expect(model.read('/Products(1)', undefined, { groupId: '$direct' })).rejects.toBe(reason)
    expect(retryHandler).toHaveBeenCalledTimes(1)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('sends the V4 continue-on-error preference only on the selected batch', async () => {
    const batchPreferences: Array<string | null> = []
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init: RequestInit = {}) => {
      batchPreferences.push(new Headers(init.headers).get('prefer'))
      return batchResponse()
    })
    const model = createODataV4Model({ serviceUrl: 'https://example.test/odata', csrfToken: 'test-token', fetch: fetcher })
    model.setContinueOnError('manual')

    const first = model.update('/Products(1)', { Name: 'First' }, { groupId: 'manual' })
    await model.submitBatch('manual')
    await first

    const second = model.update('/Products(2)', { Name: 'Second' }, { groupId: 'manual' })
    await model.submitBatch('manual')
    await second

    expect(batchPreferences).toEqual(['odata.continue-on-error', null])
    expect(() => model.setContinueOnError('$direct')).toThrow(/Direct submit mode/)
    expect(() => model.setContinueOnError('bad group id')).toThrow(/Invalid OData V4 group ID/)
  })

  it('allows setting V4 continue-on-error after submitBatch while the request is preparing', async () => {
    let allowMetadata!: () => void
    const metadataGate = new Promise<void>(resolve => allowMetadata = resolve)
    const batchPreferences: Array<string | null> = []
    const fetcher = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      if (new Headers(init.headers).get('x-csrf-token') === 'Fetch') {
        await metadataGate
        return new Response(null, { headers: { 'x-csrf-token': 'token' } })
      }
      batchPreferences.push(new Headers(init.headers).get('prefer'))
      return batchResponse()
    })
    const model = createODataV4Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher })
    const update = model.update('/Products(1)', { Name: 'Late preference' }, { groupId: 'late' })
    const submitted = model.submitBatch('late')
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1))

    model.setContinueOnError('late')
    allowMetadata()
    await submitted
    await update

    expect(batchPreferences).toEqual(['odata.continue-on-error'])
  })

  it('rejects V4 continue-on-error when a strict request shares its change set', async () => {
    const model = createODataV4Model({ serviceUrl: 'https://example.test/odata', csrfToken: 'test-token' })
    const strict = model.update('/Products(1)', { Name: 'Strict' }, {
      groupId: 'strict',
      headers: { Prefer: 'handling=strict' },
    })
    const normal = model.update('/Products(2)', { Name: 'Normal' }, { groupId: 'strict' })
    const strictRejected = expect(strict).rejects.toThrow('Pending OData changes in group "strict" were reset.')
    const normalRejected = expect(normal).rejects.toThrow('Pending OData changes in group "strict" were reset.')

    expect(() => model.setContinueOnError('strict')).toThrow('Each request with strict handling must belong to its own change set')
    await model.resetChanges('strict')
    await Promise.all([strictRejected, normalRejected])
  })

  it('reads loaded V2 values and invalidates only matching bound entity cache entries', async () => {
    const pages = [
      [
        { ID: 1, Name: 'One', Details: { Note: 'nested value' }, __metadata: { uri: 'Products(1)', type: 'Demo.Product' } },
        { ID: 2, Name: 'Two', __metadata: { uri: 'Products(2)', type: 'Demo.Category' } },
      ],
      [
        { ID: 1, Name: 'One refreshed', __metadata: { uri: 'Products(1)', type: 'Demo.Product' } },
        { ID: 2, Name: 'Two refreshed', __metadata: { uri: 'Products(2)', type: 'Demo.Category' } },
      ],
    ]
    let pageIndex = 0
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      defaultCountMode: ODataV2CountModes.None,
      fetch: async () => jsonResponse({ d: { results: pages[Math.min(pageIndex++, pages.length - 1)] } }),
    })
    const binding = model.bindList('/Products', { pageSize: 2, countMode: ODataV2CountModes.None })
    const [first, second] = await binding.requestContexts(0, 2)
    expect(first).toBeDefined()
    expect(second).toBeDefined()

    expect(model.getProperty('/Products(1)/Name')).toBe('One')
    expect(model.getProperty('Name', first)).toBe('One')
    expect(model.getData('/Products(1)')).toBe(first?.getObject())
    expect(model.getData('Name', first)).toBe('One')
    const copied = model.getProperty('/Products(1)', undefined, true)
    expect(copied).toEqual(first?.getObject())
    expect(copied).not.toBe(first?.getObject())

    model.invalidate((key, entry) => key === 'Products(1)' && entry.ID === 1)
    expect(first?.getProperty('__metadata/invalid')).toBe(true)
    expect(second?.getProperty('__metadata/invalid')).toBeUndefined()
    model.invalidateEntityType('Demo.Category')
    expect(second?.getProperty('__metadata/invalid')).toBe(true)

    await binding.requestContexts(0, 2)
    expect(first?.getObject()).toMatchObject({ Name: 'One refreshed' })
    expect(first?.getProperty('__metadata/invalid')).toBeUndefined()
    expect(second?.getObject()).toMatchObject({ Name: 'Two refreshed' })
    expect(second?.getProperty('__metadata/invalid')).toBeUndefined()

    model.invalidateEntry('/Products(1)')
    expect(first?.getProperty('__metadata/invalid')).toBe(true)
    model.invalidateEntry(second!)
    expect(second?.getProperty('__metadata/invalid')).toBe(true)
    model.invalidateEntry('https://other.test/odata/Products(1)')
    expect(first?.getProperty('__metadata/invalid')).toBe(true)
    model.invalidate()
    expect(first?.getProperty('__metadata/invalid')).toBe(true)
    expect(second?.getProperty('__metadata/invalid')).toBe(true)
    binding.destroy()
  })

  it('keeps V2 getOriginalProperty on the server snapshot across local edits, writes, and refreshes', async () => {
    let product = {
      ID: 1,
      Name: 'Server name',
      Details: { Label: 'Server label' },
      __metadata: { uri: 'Products(1)', type: 'Demo.Product' },
    }
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      csrfToken: 'original-property-token',
      defaultCountMode: ODataV2CountModes.None,
      fetch: async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const url = new URL(input.toString())
        if (init.method === 'GET' && url.pathname.endsWith('/Products'))
          return jsonResponse({ d: { results: [product], __count: '1' } })
        if (init.method === 'MERGE') {
          product = { ...product, ...JSON.parse(String(init.body)) as typeof product }
          return new Response(null, { status: 204 })
        }
        throw new Error(`Unexpected OData request: ${init.method ?? 'GET'} ${url.pathname}`)
      },
    })
    const binding = model.bindList('/Products', { pageSize: 1, countMode: ODataV2CountModes.None })
    const [context] = await binding.requestContexts(0, 1)
    expect(context).toBeDefined()

    expect(model.getOriginalProperty('/Products(1)/Name')).toBe('Server name')
    expect(model.getOriginalProperty('Details/Label', context)).toBe('Server label')
    expect(model.getOriginalProperty('Name')).toBeNull()
    expect(model.getOriginalProperty('/Products(99)/Name')).toBeNull()
    expect(model.getOriginalProperty('Missing', context)).toBeUndefined()

    context!.setProperty('Name', 'Optimistic name')
    context!.setProperty('Details/Label', 'Optimistic label')
    expect(model.getProperty('Name', context)).toBe('Optimistic name')
    expect(model.getOriginalProperty('Name', context)).toBe('Server name')
    expect(model.getOriginalProperty('Details/Label', context)).toBe('Server label')

    const property = model.bindProperty<string>('Name', context!, { groupId: '$direct', refreshAfterChange: false })
    await property.setValue('Accepted name')
    expect(model.getOriginalProperty('/Products(1)/Name')).toBe('Accepted name')
    expect(model.getOriginalProperty('Name', context)).toBe('Accepted name')

    context!.setProperty('Name', 'Later local edit')
    expect(model.getProperty('Name', context)).toBe('Later local edit')
    expect(model.getOriginalProperty('Name', context)).toBe('Accepted name')

    product = { ...product, Name: 'Refreshed name' }
    await binding.refresh()
    const refreshedContext = binding.contexts.value[0]
    expect(model.getOriginalProperty('/Products(1)/Name')).toBe('Refreshed name')
    expect(model.getOriginalProperty('Name', refreshedContext)).toBe('Refreshed name')

    property.destroy()
    binding.destroy()
  })

  it('projects loaded V2 getObject data using SAP select, expand, and deferred navigation semantics', async () => {
    const metadata = deepCreateMetadata.replace(
      '<edm:Property Name="Name" Type="Edm.String" />',
      '<edm:Property Name="Name" Type="Edm.String" /><edm:Property Name="Price" Type="Edm.Decimal" />',
    )
    const order = {
      ID: 1,
      Name: 'Order one',
      Items: [
        { ID: 10, Name: 'First item', __metadata: { uri: 'https://example.test/odata/Items(10)', type: 'Demo.Item' } },
        { ID: 11, Name: 'Second item', __metadata: { uri: 'https://example.test/odata/Items(11)', type: 'Demo.Item' } },
      ],
      Customer: { ID: 20, __metadata: { uri: 'https://example.test/odata/Customers(20)', type: 'Demo.Customer' } },
      __metadata: { uri: 'https://example.test/odata/Orders(1)', type: 'Demo.Order' },
    }
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      defaultCountMode: ODataV2CountModes.None,
      fetch: async (input) => {
        const path = new URL(input.toString()).pathname
        if (path.endsWith('/$metadata'))
          return new Response(metadata, { headers: { 'content-type': 'application/xml' } })
        if (path.endsWith('/Orders'))
          return jsonResponse({ d: { results: [order] } })
        throw new Error(`Unexpected OData request path: ${path}`)
      },
    })
    await model.getMetadata()
    const binding = model.bindList('/Orders', { countMode: ODataV2CountModes.None })
    const [context] = await binding.requestContexts(0, 1)

    const entity = model.getObject<ODataEntity>('/Orders(1)')
    expect(entity).toEqual(order)
    expect(entity).not.toBe(order)

    const projected = model.getObject<ODataEntity>('/Orders(1)', {
      select: 'Name,Items/ID,Items/Name,Customer/ID',
      expand: 'Items,Customer',
    })
    expect(projected).toEqual({
      Name: 'Order one',
      __metadata: order.__metadata,
      Items: [
        { ID: 10, Name: 'First item', __metadata: order.Items[0]!.__metadata },
        { ID: 11, Name: 'Second item', __metadata: order.Items[1]!.__metadata },
      ],
      Customer: { ID: 20, __metadata: order.Customer.__metadata },
    })
    expect(model.getObject<ODataEntity>('', context, { select: 'Name' })).toEqual({ Name: 'Order one', __metadata: order.__metadata })

    expect(model.getObject<ODataEntity>('/Orders(1)', { select: 'Name,Items' })).toEqual({
      Name: 'Order one',
      __metadata: order.__metadata,
      Items: { __deferred: { uri: 'https://example.test/odata/Orders(1)/Items' } },
    })
    expect(model.getObject('/Orders(1)', { select: 'Price' })).toBeUndefined()
    binding.destroy()
  })

  it('dereferences V2 expanded __ref and __list entries from other loaded bindings', async () => {
    const order = {
      ID: 1,
      Items: { __list: ['Items(10)'] },
      Customer: { __ref: 'Customers(20)' },
      __metadata: { uri: 'https://example.test/odata/Orders(1)', type: 'Demo.Order' },
    }
    const item = { ID: 10, Name: 'Referenced item', __metadata: { uri: 'https://example.test/odata/Items(10)', type: 'Demo.Item' } }
    const customer = { ID: 20, __metadata: { uri: 'https://example.test/odata/Customers(20)', type: 'Demo.Customer' } }
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      defaultCountMode: ODataV2CountModes.None,
      fetch: async (input) => {
        const path = new URL(input.toString()).pathname
        if (path.endsWith('/$metadata'))
          return new Response(deepCreateMetadata, { headers: { 'content-type': 'application/xml' } })
        if (path.endsWith('/Orders'))
          return jsonResponse({ d: { results: [order] } })
        if (path.endsWith('/Items'))
          return jsonResponse({ d: { results: [item] } })
        if (path.endsWith('/Customers'))
          return jsonResponse({ d: { results: [customer] } })
        throw new Error(`Unexpected OData request path: ${path}`)
      },
    })
    await model.getMetadata()
    const orders = model.bindList('/Orders', { countMode: ODataV2CountModes.None })
    const items = model.bindList('/Items', { countMode: ODataV2CountModes.None })
    const customers = model.bindList('/Customers', { countMode: ODataV2CountModes.None })
    await Promise.all([
      orders.requestContexts(0, 1),
      items.requestContexts(0, 1),
      customers.requestContexts(0, 1),
    ])

    expect(model.getObject('/Orders(1)', {
      select: 'Items/ID,Items/Name,Customer/ID',
      expand: 'Items,Customer',
    })).toEqual({
      __metadata: order.__metadata,
      Items: [{ ID: 10, Name: 'Referenced item', __metadata: item.__metadata }],
      Customer: { ID: 20, __metadata: customer.__metadata },
    })
    orders.destroy()
    items.destroy()
    customers.destroy()
  })

  it('resolves loaded V2 list indices to canonical entity paths when requested', async () => {
    let orderId = 7
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(input.toString()).pathname
      if (path.endsWith('/Orders')) {
        return jsonResponse({
          d: {
            results: [{ ID: orderId, __metadata: { uri: `https://example.test/odata/Orders(${orderId})` } }],
          },
        })
      }
      if (path.endsWith('/Orders(7)/Items')) {
        return jsonResponse({ d: { results: [{ ID: 42, __metadata: { uri: 'https://example.test/odata/Items(42)' } }] } })
      }
      throw new Error(`Unexpected OData request path: ${path}`)
    })
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      defaultCountMode: ODataV2CountModes.None,
      fetch: fetcher,
    })
    const orders = model.bindList('/Orders', { pageSize: 1, countMode: ODataV2CountModes.None })
    const [order] = await orders.requestContexts(0, 1)

    expect(order?.getPath()).toBe('/Orders(7)')
    expect(model.resolve('/Orders/0/Name')).toBe('/Orders/0/Name')
    expect(model.resolve('/Orders/0/Name', undefined, true)).toBe('/Orders(7)/Name')
    expect(model.resolve('Name', order, true)).toBe('/Orders(7)/Name')

    const items = model.bindList('/Orders(7)/Items', { pageSize: 1, countMode: ODataV2CountModes.None })
    const [item] = await items.requestContexts(0, 1)
    expect(item?.getPath()).toBe('/Items(42)')
    expect(model.resolve('/Orders(7)/Items/0/Name', undefined, true)).toBe('/Items(42)/Name')

    orderId = 8
    await orders.refresh()
    expect(model.resolve('/Orders/0/Name', undefined, true)).toBe('/Orders(8)/Name')
    expect(model.resolve('/Orders(7)/Items/0/Name', undefined, true)).toBe('/Orders(7)/Items/0/Name')
    orders.destroy()
    items.destroy()
  })

  it('applies SAP V2 canonical request defaults and per-binding or per-operation overrides', async () => {
    const requests: Array<{ path: string, search: URLSearchParams, method: string }> = []
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input.toString())
      const method = String(init?.method ?? 'GET').toUpperCase()
      requests.push({ path: url.pathname, search: new URLSearchParams(url.search), method })
      if (url.pathname === '/odata/Orders' && method === 'GET') {
        return jsonResponse({
          d: { results: [{ ID: 7, Name: 'Order', __metadata: { uri: 'https://example.test/odata/Orders(7)' } }] },
        })
      }
      if (method === 'MERGE')
        return new Response(null, { status: 204 })
      if (url.pathname.endsWith('/Items'))
        return jsonResponse({ d: { results: [] } })
      return jsonResponse({ d: { ID: 7, Name: 'Order' } })
    })
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      defaultCountMode: ODataV2CountModes.None,
      canonicalRequests: true,
      csrfToken: 'canonical-test-token',
      refreshAfterChange: false,
      fetch: fetcher,
    })
    expect(model.canonicalRequestsEnabled()).toBe(true)

    const orders = model.bindList('/Orders', { pageSize: 1, countMode: ODataV2CountModes.None })
    await orders.requestContexts(0, 1)

    await model.read('/Orders/0/Items')
    expect(requests.at(-1)?.path).toBe('/odata/Orders(7)/Items')
    await model.read('/Orders/0/Items', undefined, { canonicalRequest: false })
    expect(requests.at(-1)?.path).toBe('/odata/Orders/0/Items')

    const canonicalList = model.bindList('/Orders/0/Items', {
      pageSize: 1,
      countMode: ODataV2CountModes.None,
      bCanonicalRequest: true,
    })
    await canonicalList.requestContexts(0, 1)
    expect(requests.at(-1)?.path).toBe('/odata/Orders(7)/Items')

    const nonCanonicalList = model.bindList('/Orders/0/Items', {
      pageSize: 1,
      countMode: ODataV2CountModes.None,
      bCanonicalRequest: false,
    })
    await nonCanonicalList.requestContexts(0, 1)
    expect(requests.at(-1)?.path).toBe('/odata/Orders/0/Items')

    const contextBinding = model.bindContext('/Orders/0', { $select: ['ID'], canonicalRequest: true })
    await contextBinding.ready
    expect(requests.at(-1)?.path).toBe('/odata/Orders(7)')
    expect(requests.at(-1)?.search.get('$select')).toBe('ID')
    expect(requests.at(-1)?.search.has('canonicalRequest')).toBe(false)

    await model.update('/Orders/0', { Name: 'Updated' }, { canonicalRequest: true, groupId: '$direct' })
    expect(requests.at(-1)?.path).toBe('/odata/Orders(7)')
    expect(requests.at(-1)?.method).toBe('MERGE')

    orders.destroy()
    canonicalList.destroy()
    nonCanonicalList.destroy()
    contextBinding.destroy()

    const optInModel = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      defaultCountMode: ODataV2CountModes.None,
      canonicalRequests: false,
      fetch: fetcher,
    })
    expect(optInModel.canonicalRequestsEnabled()).toBe(false)
    const optInOrders = optInModel.bindList('/Orders', { pageSize: 1, countMode: ODataV2CountModes.None })
    await optInOrders.requestContexts(0, 1)
    await optInModel.read('/Orders/0/Items', undefined, { canonicalRequest: true })
    expect(requests.at(-1)?.path).toBe('/odata/Orders(7)/Items')
    optInOrders.destroy()
  })

  it('uses loaded V2 metadata to canonicalize keyed navigation paths', async () => {
    const metadata = `
      <edmx:Edmx xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx" xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata" Version="1.0">
        <edmx:DataServices m:DataServiceVersion="2.0">
          <Schema xmlns="http://schemas.microsoft.com/ado/2006/04/edm" Namespace="Example">
            <EntityType Name="Order">
              <Key><PropertyRef Name="ID" /></Key>
              <Property Name="ID" Type="Edm.Int32" Nullable="false" />
              <NavigationProperty Name="ToItems" Relationship="Example.OrderItems" FromRole="Order" ToRole="Items" />
            </EntityType>
            <EntityType Name="Item"><Key><PropertyRef Name="ID" /></Key><Property Name="ID" Type="Edm.Int32" Nullable="false" /></EntityType>
            <Association Name="OrderItems">
              <End Type="Example.Order" Role="Order" Multiplicity="1" />
              <End Type="Example.Item" Role="Items" Multiplicity="*" />
            </Association>
            <EntityContainer Name="Container" m:IsDefaultEntityContainer="true">
              <EntitySet Name="Orders" EntityType="Example.Order" />
              <EntitySet Name="Items" EntityType="Example.Item" />
              <AssociationSet Name="OrderItems" Association="Example.OrderItems">
                <End Role="Order" EntitySet="Orders" />
                <End Role="Items" EntitySet="Items" />
              </AssociationSet>
            </EntityContainer>
          </Schema>
        </edmx:DataServices>
      </edmx:Edmx>`
    const requests: URL[] = []
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(input.toString())
      requests.push(url)
      if (url.pathname.endsWith('/$metadata'))
        return new Response(metadata, { headers: { 'content-type': 'application/xml' } })
      return jsonResponse({ d: { ID: 42 } })
    })
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      canonicalRequests: true,
      fetch: fetcher,
    })
    await model.getMetadata()

    const deepPath = '/Orders(7)/ToItems(42)/Name'
    expect(model.resolve(deepPath, undefined, true)).toBe('/Items(42)/Name')
    expect(model.resolve(deepPath)).toBe(deepPath)
    await model.read(deepPath)
    expect(requests.at(-1)?.pathname).toBe('/odata/Items(42)/Name')
    await model.read(deepPath, undefined, { canonicalRequest: false })
    expect(requests.at(-1)?.pathname).toBe('/odata/Orders(7)/ToItems(42)/Name')
  })

  it('exposes the V2 SAP security-token lifecycle and shares token requests', async () => {
    const requests: Array<{ url: URL, headers: Headers }> = []
    let tokenNumber = 0
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input.toString())
      requests.push({ url, headers: new Headers(init?.headers) })
      tokenNumber++
      return new Response('', { headers: { 'x-csrf-token': `token-${tokenNumber}` } })
    })
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata?sap-client=100',
      fetch: fetcher,
    })

    expect(model.getSecurityToken()).toBeUndefined()
    expect(fetcher).toHaveBeenCalledTimes(1)
    const tokens = await Promise.all([model.securityTokenAvailable(), model.securityTokenAvailable()])
    expect(tokens).toEqual(['token-1', 'token-1'])
    expect(model.getSecurityToken()).toBe('token-1')
    expect(model.getHeaders()['x-csrf-token']).toBe('token-1')
    expect(requests).toHaveLength(1)
    expect(requests[0]?.url.pathname).toBe('/odata/')
    expect(requests[0]?.url.searchParams.get('sap-client')).toBe('100')
    expect(requests[0]?.headers.get('x-csrf-token')).toBe('Fetch')

    await expect(model.refreshSecurityToken()).resolves.toBe('token-2')
    expect(model.getSecurityToken()).toBe('token-2')
    expect(requests).toHaveLength(2)
  })

  it('disables and re-enables automatic V2 CSRF handling', async () => {
    const requests: Array<{ url: URL, headers: Headers }> = []
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input.toString())
      requests.push({ url, headers: new Headers(init?.headers) })
      if (url.pathname.endsWith('/$metadata'))
        return new Response('', { headers: { 'x-csrf-token': 'managed-token' } })
      if (url.pathname.endsWith('/$batch'))
        return batchResponse()
      return new Response(null, { status: 204 })
    })
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      tokenHandling: false,
      fetch: fetcher,
    })

    await model.update('/Products(1)', { Name: 'No token' }, { groupId: '$direct' })
    expect(requests).toHaveLength(1)
    expect(requests[0]?.url.pathname).toBe('/odata/Products(1)')
    expect(requests[0]?.headers.has('x-csrf-token')).toBe(false)

    model.setTokenHandlingEnabled(true)
    await model.update('/Products(1)', { Name: 'Managed token' }, { groupId: '$direct' })
    expect(requests[1]?.url.pathname).toBe('/odata/$metadata')
    expect(requests[1]?.headers.get('x-csrf-token')).toBe('Fetch')
    expect(requests[2]?.url.pathname).toBe('/odata/Products(1)')
    expect(requests[2]?.headers.get('x-csrf-token')).toBe('managed-token')

    model.setTokenHandlingEnabled(false)
    await model.update('/Products(1)', { Name: 'Cached token suppressed' }, { groupId: '$direct' })
    expect(requests).toHaveLength(4)
    expect(requests[3]?.url.pathname).toBe('/odata/Products(1)')
    expect(requests[3]?.headers.has('x-csrf-token')).toBe(false)

    model.setDeferredGroups(['deferred'])
    const queuedWrite = model.update('/Products(1)', { Name: 'Batch without token' }, { groupId: 'deferred' })
    await model.submitChanges({ groupId: 'deferred' })
    await queuedWrite
    expect(requests).toHaveLength(5)
    expect(requests[4]?.url.pathname).toBe('/odata/$batch')
    expect(requests[4]?.headers.has('x-csrf-token')).toBe(false)
  })

  it('matches SAP OData V2 useBatch construction, toggling, and deferred group dispatch', async () => {
    const requests: Array<{ url: URL, method: string, body?: string }> = []
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      useBatch: false,
      csrfToken: 'test-token',
      fetch: async (input, init = {}) => {
        const url = new URL(input.toString())
        const method = String(init.method ?? 'GET')
        requests.push({ url, method, body: typeof init.body === 'string' ? init.body : undefined })
        if (url.pathname.endsWith('/$batch'))
          return batchResponse()
        if (method === 'GET')
          return jsonResponse({ d: { ID: 1, Name: 'Keyboard' } })
        return new Response(null, { status: 204 })
      },
    })
    model.setDeferredGroups(['manual'])

    await model.read('/Products(1)', undefined, { groupId: 'manual' })
    await model.update('/Products(1)', { Name: 'Immediate' }, { groupId: 'manual' })
    expect(requests.map(request => [request.method, request.url.pathname])).toEqual([
      ['GET', '/odata/Products(1)'],
      ['MERGE', '/odata/Products(1)'],
    ])

    expect(() => model.createEntry('/Products', { expand: 'ToItems' })).toThrow('only supported if batch mode is used')

    model.setUseBatch(true)
    const queuedWhileEnabled = model.update('/Products(1)', { Name: 'Flushed directly' }, { groupId: 'manual' })
    expect(requests).toHaveLength(2)
    model.setUseBatch(false)
    await model.submitChanges({ groupId: 'manual' })
    await queuedWhileEnabled
    expect(requests[2]).toMatchObject({ method: 'MERGE', url: new URL('https://example.test/odata/Products(1)') })
    expect(requests[2]?.body).toBe(JSON.stringify({ Name: 'Flushed directly' }))

    model.setUseBatch(true)
    const queuedForBatch = model.update('/Products(1)', { Name: 'Batched' }, { groupId: 'manual' })
    await model.submitChanges({ groupId: 'manual' })
    await queuedForBatch
    expect(requests[3]?.method).toBe('POST')
    expect(requests[3]?.url.pathname).toBe('/odata/$batch')
    expect(requests[3]?.body).toContain('MERGE Products(1) HTTP/1.1')
    expect(requests[3]?.body).toContain(JSON.stringify({ Name: 'Batched' }))
  })

  it('matches SAP V2 deferred group defaults, replacement, aliases, and auto submission', async () => {
    const requests: Array<{ url: URL, body?: string }> = []
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      csrfToken: 'deferred-groups-token',
      fetch: async (input, init = {}) => {
        const url = new URL(input.toString())
        requests.push({ url, body: typeof init.body === 'string' ? init.body : undefined })
        return batchResponse()
      },
    })

    expect(model.getDeferredGroups()).toEqual(['changes'])
    expect(model.getDeferredBatchGroups()).toEqual(['changes'])
    const defaultSnapshot = model.getDeferredGroups()
    defaultSnapshot.push('mutated')
    expect(model.getDeferredGroups()).toEqual(['changes'])

    model.setDeferredBatchGroups(['manual', 'manual'])
    expect(model.getDeferredGroups()).toEqual(['manual'])
    const legacySnapshot = model.getDeferredBatchGroups()
    legacySnapshot.push('mutated')
    expect(model.getDeferredBatchGroups()).toEqual(['manual'])
    model.setDeferredGroups(['manual', 'other'])

    const automaticWrite = model.update('/Products(1)', { Name: 'Automatic' }, { groupId: 'automatic' })
    await model.submitChanges({ groupId: 'automatic' })
    await automaticWrite
    expect(requests).toHaveLength(1)
    expect(requests[0]?.url.pathname).toBe('/odata/$batch')
    expect(requests[0]?.body).toContain(JSON.stringify({ Name: 'Automatic' }))

    const manualWrite = model.update('/Products(2)', { Name: 'Deferred' }, { groupId: 'manual' })
    const otherWrite = model.update('/Products(3)', { Name: 'Also deferred' }, { groupId: 'other' })
    expect(model.hasPendingChanges('manual')).toBe(true)
    expect(model.hasPendingChanges('other')).toBe(true)
    expect(requests).toHaveLength(1)
    await model.submitChanges()
    await Promise.all([manualWrite, otherWrite])
    expect(requests).toHaveLength(3)
    expect(requests[1]?.body).toContain(JSON.stringify({ Name: 'Deferred' }))
    expect(requests[2]?.body).toContain(JSON.stringify({ Name: 'Also deferred' }))
  })

  it('forces only the matching queued V2 entity update to use a wildcard ETag', async () => {
    const requests: Array<{ url: URL, body?: string }> = []
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      csrfToken: 'force-update-token',
      fetch: async (input, init = {}) => {
        requests.push({
          url: new URL(input.toString()),
          body: typeof init.body === 'string' ? init.body : undefined,
        })
        return multiChangeSetBatchResponse([2])
      },
    })
    model.setDeferredGroups(['manual'])
    const forcedWrite = model.update('/Products(1)', { Name: 'Forced' }, { groupId: 'manual', etag: 'W/"1"' })
    const retainedWrite = model.update('/Products(2)', { Name: 'Retained' }, { groupId: 'manual', etag: 'W/"2"' })

    model.forceEntityUpdate('Products(1)')
    await model.submitChanges({ groupId: 'manual' })
    await Promise.all([forcedWrite, retainedWrite])

    const batch = requests[0]?.body ?? ''
    expect(batch).toMatch(/If-Match:\s*\*/i)
    expect(batch).not.toContain('W/"1"')
    expect(batch).toContain('W/"2"')
  })

  it('matches SAP V2 pending-request tracking separately from deferred pending changes', async () => {
    let resolveBatch!: (response: Response) => void
    const batchResponsePromise = new Promise<Response>((resolve) => {
      resolveBatch = resolve
    })
    const fetcher = vi.fn(() => batchResponsePromise)
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      csrfToken: 'pending-requests-token',
      fetch: fetcher,
    })

    expect(model.hasPendingRequests()).toBe(false)
    const update = model.update('/Products(1)', { Name: 'Queued' }, { groupId: 'changes' })
    expect(model.hasPendingChanges()).toBe(true)
    expect(model.hasPendingRequests()).toBe(false)
    expect(fetcher).not.toHaveBeenCalled()

    const submission = model.submitChanges()
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1))
    expect(model.hasPendingRequests()).toBe(true)

    resolveBatch(batchResponse())
    await Promise.all([submission, update])
    expect(model.hasPendingChanges()).toBe(false)
    expect(model.hasPendingRequests()).toBe(false)
  })

  it('clears V2 pending-request state when a fetch rejects', async () => {
    let rejectFetch!: (reason: Error) => void
    const fetchPromise = new Promise<Response>((_resolve, reject) => {
      rejectFetch = reject
    })
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      tokenHandling: false,
      fetch: () => fetchPromise,
    })
    const read = model.read<{ ID: number }>('/Products(1)', undefined, { groupId: '$direct' })

    await vi.waitFor(() => expect(model.hasPendingRequests()).toBe(true))
    rejectFetch(new Error('Connection lost'))
    await expect(read).rejects.toThrow('Connection lost')
    expect(model.hasPendingRequests()).toBe(false)
  })

  it('keeps V2 pending-request state until a streamed response body is consumed', async () => {
    let controller!: ReadableStreamDefaultController<Uint8Array>
    const encoder = new TextEncoder()
    const fetcher = vi.fn(async () => new Response(new ReadableStream<Uint8Array>({
      start(streamController) {
        controller = streamController
        controller.enqueue(encoder.encode('{"d":'))
      },
    }), { headers: { 'content-type': 'application/json' } }))
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      tokenHandling: false,
      fetch: fetcher,
    })
    const read = model.read<{ ID: number }>('/Products(1)', undefined, { groupId: '$direct' })

    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1))
    expect(model.hasPendingRequests()).toBe(true)
    controller.enqueue(encoder.encode('{"ID":1}}'))
    controller.close()

    await expect(read).resolves.toEqual({ ID: 1 })
    expect(model.hasPendingRequests()).toBe(false)
  })

  it('matches SAP V2/V4 binding-mode defaults, supported modes, and binding snapshots', () => {
    const v2 = createODataV2Model({ serviceUrl: 'https://example.test/odata' })
    const v2Context = new ODataContext('/Products(1)', { Name: 'Monitor' })
    const v2OneWayBinding = v2.bindProperty('Name', v2Context)
    expect(v2.getDefaultBindingMode()).toBe('OneWay')
    expect(v2.isBindingModeSupported('OneTime')).toBe(true)
    expect(v2.isBindingModeSupported('OneWay')).toBe(true)
    expect(v2.isBindingModeSupported('TwoWay')).toBe(true)
    expect(v2.isBindingModeSupported('Unsupported')).toBe(false)
    v2OneWayBinding.value.value = 'Ignored by one-way binding'
    expect(v2Context.getProperty('Name')).toBe('Monitor')
    expect(v2.setDefaultBindingMode('TwoWay')).toBe(v2)
    const v2TwoWayBinding = v2.bindProperty('Name', v2Context)
    expect(v2TwoWayBinding.mode).toBe('TwoWay')
    v2TwoWayBinding.value.value = 'Updated by two-way binding'
    expect(v2Context.getProperty('Name')).toBe('Updated by two-way binding')
    expect(v2OneWayBinding.mode).toBe('OneWay')

    const configuredV2 = createODataV2Model({ serviceUrl: 'https://example.test/odata', defaultBindingMode: 'OneTime' })
    expect(configuredV2.getDefaultBindingMode()).toBe('OneTime')
    const oneTimeContext = new ODataContext('/Products(2)', { Name: 'Initial' })
    const oneTimeBinding = configuredV2.bindProperty('Name', oneTimeContext)
    oneTimeContext.setProperty('Name', 'Later')
    expect(oneTimeBinding.value.value).toBe('Initial')

    const v4 = createODataV4Model({ serviceUrl: 'https://example.test/odata' })
    expect(v4.getDefaultBindingMode()).toBe('TwoWay')
    expect(v4.isBindingModeSupported('TwoWay')).toBe(true)

    const sharedV4 = createODataV4Model({ serviceUrl: 'https://example.test/odata', sharedRequests: true })
    expect(sharedV4.getDefaultBindingMode()).toBe('OneWay')
    expect(sharedV4.isBindingModeSupported('OneTime')).toBe(true)
    expect(sharedV4.isBindingModeSupported('OneWay')).toBe(true)
    expect(sharedV4.isBindingModeSupported('TwoWay')).toBe(false)
    expect(() => sharedV4.setDefaultBindingMode('TwoWay')).toThrow('not supported by this model')
  })

  it('formats, parses, validates, and changes mode for OData property bindings', async () => {
    const requests: Array<{ method?: string, body?: BodyInit | null }> = []
    const quantityType: ODataPropertyType = {
      formatValue(value, targetType) {
        expect(targetType).toBe('string')
        return `${value} units`
      },
      parseValue(value) {
        const match = /^(-?\d+) units$/.exec(String(value))
        if (!match)
          throw new Error('Enter a whole number of units')
        return Number(match[1])
      },
      validateValue(value) {
        if (Number(value) < 0)
          throw new Error('Quantity cannot be negative')
      },
      getModelFormat: () => ({
        format: value => Number(value),
        parse: value => Number(value),
      }),
    }
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      updateGroupId: '$direct',
      csrfToken: 'test-token',
      fetch: async (_input, init = {}) => {
        requests.push({ method: init.method, body: init.body })
        return new Response(null, { status: 204 })
      },
    })
    const context = new ODataContext('/Products(1)', { ID: 1, Quantity: 4 })
    const binding = model.bindProperty<number>('Quantity', context, { mode: 'TwoWay', type: quantityType })
    const changed = vi.fn()
    binding.attachChange(changed)

    expect(binding.getBindingMode()).toBe('TwoWay')
    expect(binding.getValue()).toBe(4)
    expect(binding.getExternalValue()).toBe('4 units')
    expect(binding.getInternalValue()).toBe(4)
    await expect(binding.setExternalValue('7 units')).resolves.toBe(true)
    expect(context.getProperty('Quantity')).toBe(7)
    expect(requests).toEqual([{ method: 'PATCH', body: JSON.stringify({ Quantity: 7 }) }])
    expect(changed).toHaveBeenCalled()

    await expect(binding.setExternalValue('not a quantity')).rejects.toThrow('Enter a whole number of units')
    expect(binding.getValueState()).toBe('Error')
    expect(binding.getValueStateText()).toBe('Enter a whole number of units')
    expect(context.getProperty('Quantity')).toBe(7)
    expect(requests).toHaveLength(1)

    await expect(binding.setExternalValue('-1 units')).rejects.toThrow('Quantity cannot be negative')
    expect(context.getProperty('Quantity')).toBe(7)
    expect(requests).toHaveLength(1)

    await expect(binding.setExternalValue('8 units')).resolves.toBe(true)
    expect(binding.getValueState()).toBe('None')
    expect(binding.getValueStateText()).toBe('')
    expect(context.getProperty('Quantity')).toBe(8)

    const oneWay = model.bindProperty<number>('Quantity', context, { mode: 'OneWay', type: quantityType })
    await expect(oneWay.setExternalValue('9 units')).resolves.toBe(false)
    expect(oneWay.getBindingMode()).toBe('OneWay')
    oneWay.setBindingMode('TwoWay')
    expect(oneWay.getBindingMode()).toBe('TwoWay')

    const oneTime = model.bindProperty<number>('Quantity', context, { mode: 'OneTime' })
    context.setProperty('Quantity', 10)
    expect(oneTime.getValue()).toBe(8)
    binding.destroy()
    oneWay.destroy()
    oneTime.destroy()
  })

  it('matches SAP V4 HTTP header merge, removal, copy, and request behavior', async () => {
    const requests: Array<{ url: URL, headers: Headers }> = []
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      headers: { 'Accept-Language': 'de-DE', 'X-Trace-Id': 'initial' },
      fetch: async (input, init = {}) => {
        requests.push({ url: new URL(input.toString()), headers: new Headers(init.headers) })
        return jsonResponse({ value: [] })
      },
    })

    expect(model.getHttpHeaders()).toEqual({ 'Accept-Language': 'de-DE', 'X-Trace-Id': 'initial' })
    const detachedHeaders = model.getHttpHeaders()
    detachedHeaders['X-Trace-Id'] = 'local mutation'
    expect(model.getHttpHeaders()).toEqual({ 'Accept-Language': 'de-DE', 'X-Trace-Id': 'initial' })

    model.changeHttpHeaders({ 'x-trace-id': 'updated', 'X-Tenant': 'blue' })
    expect(model.getHttpHeaders()).toEqual({ 'Accept-Language': 'de-DE', 'x-trace-id': 'updated', 'X-Tenant': 'blue' })
    model.changeHttpHeaders({ 'X-Trace-Id': undefined })
    expect(model.getHttpHeaders()).toEqual({ 'Accept-Language': 'de-DE', 'X-Tenant': 'blue' })

    await model.read('/Products')
    expect(requests).toHaveLength(1)
    expect(requests[0]?.headers.get('x-tenant')).toBe('blue')
    expect(requests[0]?.headers.has('x-trace-id')).toBe(false)
    expect(requests[0]?.headers.get('accept-language')).toBe('de-DE')
  })

  it('validates SAP V4 HTTP headers and rejects changes while requests are open', async () => {
    const model = createODataV4Model({ serviceUrl: 'https://example.test/odata' })
    const originalHeaders = model.getHttpHeaders()
    expect(() => model.changeHttpHeaders({ Accept: 'text/plain' })).toThrow('Unsupported header: Accept')
    expect(() => model.changeHttpHeaders({ 'SAP-ContextId': 'session' })).toThrow('Unsupported header: SAP-ContextId')
    expect(() => model.changeHttpHeaders({ 'X-Trace': '' })).toThrow('Unsupported value for header')
    expect(() => model.changeHttpHeaders({ 'X-Trace': 'one', 'x-trace': 'two' })).toThrow('Duplicate header x-trace')
    expect(() => model.changeHttpHeaders({ 'X-Trace': 'bad\r\nvalue' })).toThrow('Unsupported value for header')
    expect(model.getHttpHeaders()).toEqual(originalHeaders)

    let releaseRequest: ((response: Response) => void) | undefined
    const pendingModel = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      fetch: () => new Promise<Response>((resolve) => {
        releaseRequest = resolve
      }),
    })
    const pendingRead = pendingModel.read('/Products')
    await Promise.resolve()
    expect(releaseRequest).toBeDefined()
    expect(() => pendingModel.changeHttpHeaders({ 'X-Tenant': 'blue' })).toThrow('Unexpected open requests')
    releaseRequest!(jsonResponse({ value: [] }))
    await pendingRead
    pendingModel.changeHttpHeaders({ 'X-Tenant': 'blue' })

    const queuedWrite = pendingModel.update('Products(\'1\')', { Name: 'Changed' }, { groupId: 'deferred' })
    const resetWrite = expect(queuedWrite).rejects.toThrow('were reset')
    expect(() => pendingModel.changeHttpHeaders({ 'X-Tenant': 'green' })).toThrow('Unexpected open requests')
    await pendingModel.resetChanges('deferred')
    await resetWrite
  })

  it('matches V2 metadata lifecycle failure modes and can refresh failed metadata', async () => {
    let attempts = 0
    const fetcher = vi.fn(async () => {
      attempts++
      if (attempts === 1)
        return new Response('metadata unavailable', { status: 503, statusText: 'Unavailable' })
      return new Response(v2KeyMetadata, { headers: { 'content-type': 'application/xml' } })
    })
    const model = createODataV2Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher })
    const metadataFailures: Array<{ statusCode?: string, responseText?: string, data?: unknown }> = []
    const metadataLoads: unknown[] = []
    model.attachMetadataFailed('metadata-event-data', (event, data) => metadataFailures.push({
      statusCode: event.getParameter('statusCode'),
      responseText: event.getParameter('responseText'),
      data,
    }))
    model.attachMetadataLoaded(event => metadataLoads.push(event.getParameter('metadata')))

    expect(model.isMetadataLoadingFailed()).toBe(false)
    const failure = model.metadataLoaded()
    await expect(Promise.race([
      failure.then(() => 'resolved'),
      new Promise<string>(resolve => setTimeout(resolve, 0, 'pending')),
    ])).resolves.toBe('pending')
    expect(model.isMetadataLoadingFailed()).toBe(true)

    await expect(model.metadataLoaded(true)).rejects.toMatchObject({ status: 503 })
    expect(metadataFailures).toEqual([{ statusCode: '503', responseText: 'metadata unavailable', data: 'metadata-event-data' }])
    await expect(model.refreshMetadata()).resolves.toBeUndefined()
    expect(model.isMetadataLoadingFailed()).toBe(false)
    expect(metadataLoads).toHaveLength(1)
    expect(metadataLoads[0]).toMatchObject({ dataServices: { dataServiceVersion: '2.0' } })
    expect(attempts).toBe(2)
  })

  it('fires metadataLoaded only after joined annotations finish', async () => {
    let releaseAnnotation!: (response: Response) => void
    const annotationResponse = new Promise<Response>((resolve) => {
      releaseAnnotation = resolve
    })
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(input.toString())
      if (url.pathname.endsWith('/$metadata'))
        return new Response(v2AnnotationMetadata, { headers: { 'content-type': 'application/xml' } })
      return annotationResponse
    })
    const model = createODataV2Model({ serviceUrl: 'https://example.test/odata', annotationURI: '/annotations.xml', fetch: fetcher })
    const loaded: unknown[] = []
    const listener = {}
    const handler = (event: { getSource: () => unknown, getParameter: <T = unknown>(name: string) => T | undefined }, data?: unknown) => {
      loaded.push({ source: event.getSource(), metadata: event.getParameter('metadata'), data })
    }
    model.attachMetadataLoaded('metadata-listener-data', handler, listener)

    const ready = model.metadataLoaded(true)
    await Promise.resolve()
    expect(loaded).toHaveLength(0)
    releaseAnnotation(new Response(v2ExternalAnnotationXml, { headers: { 'content-type': 'application/xml' } }))
    await expect(ready).resolves.toBeUndefined()

    expect(loaded).toEqual([{
      source: model,
      metadata: model.getServiceMetadata(),
      data: 'metadata-listener-data',
    }])
    model.detachMetadataLoaded(handler, listener)
  })

  it('refreshes loaded V2 metadata and returns undefined before initialization or while loading', async () => {
    let resolveMetadata!: (response: Response) => void
    let attempts = 0
    const fetcher = vi.fn(() => {
      attempts++
      return new Promise<Response>((resolve) => {
        resolveMetadata = resolve
      })
    })
    const model = createODataV2Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher })

    expect(model.refreshMetadata()).toBeUndefined()
    const initialLoad = model.metadataLoaded(true)
    expect(model.refreshMetadata()).toBeUndefined()
    resolveMetadata(new Response(v2KeyMetadata, { headers: { 'content-type': 'application/xml' } }))
    await expect(initialLoad).resolves.toBeUndefined()

    const refresh = model.refreshMetadata()
    expect(refresh).toBeInstanceOf(Promise)
    resolveMetadata(new Response(v2KeyMetadata, { headers: { 'content-type': 'application/xml' } }))
    await expect(refresh).resolves.toBeUndefined()
    expect(attempts).toBe(2)
  })

  it('returns the SAP datajs-shaped V2 service metadata after the metadata request loads', async () => {
    const fetcher = vi.fn(async () => new Response(v2KeyMetadata, { headers: { 'content-type': 'application/xml' } }))
    const model = createODataV2Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher })

    expect(model.getServiceMetadata()).toBeUndefined()
    await model.getMetadata()

    const metadata = model.getServiceMetadata()
    const schema = metadata?.dataServices?.schema?.[0]
    const entityContainer = schema?.entityContainer?.[0]
    expect(metadata).toMatchObject({
      version: '1.0',
      dataServices: { dataServiceVersion: '2.0' },
    })
    expect(schema).toMatchObject({ namespace: 'Demo', alias: 'Example' })
    expect(schema?.entityType?.map(entityType => entityType.name)).toContain('OrderDetail')
    expect(entityContainer).toMatchObject({
      name: 'Container',
      isDefaultEntityContainer: 'true',
    })
    expect((entityContainer?.entitySet as Array<{ name?: unknown }>).map(entitySet => entitySet.name)).toContain('OrderDetails')
    expect(model.getServiceMetadata()).toBe(metadata)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('exposes cached V2 metadata and annotations through SAP-style helpers and Vue metadata contexts', async () => {
    const fetcher = vi.fn(async () => new Response(v2MetaModelMetadata, { headers: { 'content-type': 'application/xml' } }))
    const model = createODataV2Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher })
    const metaModel = model.getMetaModel()

    expect(model.getMetaModel()).toBe(metaModel)
    expect(metaModel.getObject('/dataServices/schema/0/entityType/0')).toBeUndefined()
    await metaModel.loaded()

    const productType = metaModel.getODataEntityType('Example.Product')!
    expect(metaModel.getODataEntityContainer(true)).toBe('/dataServices/schema/0/entityContainer/0')
    expect(metaModel.getODataEntitySet('Products', true)).toBe('/dataServices/schema/0/entityContainer/0/entitySet/0')
    expect(metaModel.getODataEntitySet('Products')).toMatchObject({ name: 'Products', entityType: 'Example.Product' })
    expect(metaModel.getODataEntitySet('Products', false)).toMatchObject({ name: 'Products' })
    expect(metaModel.getODataComplexType('Demo.Address')).toMatchObject({ name: 'Address' })
    expect(metaModel.getODataFunctionImport('FindProducts', true)).toBe('/dataServices/schema/0/entityContainer/0/functionImport/0')
    expect(metaModel.getODataFunctionImport('FindProducts')).toMatchObject({ name: 'FindProducts' })

    const propertyPath = metaModel.getODataProperty(productType, ['Address', 'City'], true)
    expect(propertyPath).toBe('/dataServices/schema/0/complexType/0/property/0')
    expect(metaModel.getODataProperty(productType, ['Name'])).toMatchObject({
      'name': 'Name',
      'sap:label': 'Product name',
      'Org.OData.Common.V1.Label': 'Product display name',
    })
    expect(metaModel.getODataAssociationEnd(productType, 'ToSupplier')).toMatchObject({ role: 'Supplier', type: 'Demo.Supplier' })
    expect(metaModel.getODataAssociationSetEnd(productType, 'ToSupplier')).toMatchObject({ role: 'Supplier', entitySet: 'Suppliers' })

    const cityContext = metaModel.getMetaContext('/Products(42)/Address/City')
    expect(cityContext?.getPath()).toBe(propertyPath)
    expect(await cityContext?.requestObject()).toMatchObject({ name: 'City', type: 'Edm.String' })
    expect(metaModel.getMetaContext('/Products(42)/ToSupplier/Name')?.getPath()).toBe('/dataServices/schema/0/entityType/1/property/0')
    const nameContext = metaModel.getMetaContext('/Products(42)/Name')!
    await expect(metaModel.getODataValueLists(nameContext)).resolves.toEqual({
      '': { RecordType: 'com.sap.vocabularies.Common.v1.ValueListType', CollectionPath: 'Suppliers' },
      'Compact': { RecordType: 'com.sap.vocabularies.Common.v1.ValueListType', CollectionPath: 'Suppliers' },
    })

    const importContext = metaModel.getMetaContext('/FindProducts')
    expect(importContext?.getPath()).toBe('/dataServices/schema/0/entityContainer/0/functionImport/0')
    const parameterContext = metaModel.getFunctionImportParameterContext('FindProducts', 'search')
    expect(parameterContext.getPath()).toBe(`${importContext?.getPath()}/parameter/0`)
    expect(parameterContext.getObject()).toMatchObject({ name: 'search', type: 'Edm.String' })
    await expect(metaModel.getODataValueLists(parameterContext)).resolves.toEqual({
      '': { RecordType: 'com.sap.vocabularies.Common.v1.ValueListType', CollectionPath: 'Products' },
    })
    expect(() => metaModel.refresh()).toThrow('Unsupported operation: ODataMetaModel#refresh')
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('loads SAP V2 currency and unit code lists from annotated metadata and caches the collection request', async () => {
    const requests: URL[] = []
    const requestHeaders: Headers[] = []
    const fetcher = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(input.toString())
      requests.push(url)
      requestHeaders.push(new Headers(init.headers))
      if (url.pathname.endsWith('/$metadata'))
        return new Response(v2CodeListMetadata, { headers: { 'content-type': 'application/xml' } })
      if (url.pathname.endsWith('/Currencies')) {
        return jsonResponse({ d: { results: [
          { Code: 'EUR', Name: 'Euro', Scale: 2 },
          { Code: 'JPY', Name: 'Japanese yen', Scale: 0 },
          { Code: 'BAD', Name: 'Ignored row', Scale: null },
        ] } })
      }
      return new Response('', { status: 404 })
    })
    const model = createODataV2Model({ serviceUrl: 'https://example.test/odata', headers: { 'X-Tenant': 'sales' }, fetch: fetcher })
    const metadata = model.getMetaModel()

    const [currencies, units] = await Promise.all([
      metadata.requestCurrencyCodes(),
      metadata.requestUnitsOfMeasure(),
    ])
    expect(currencies).toEqual({
      EUR: { Text: 'Euro', UnitSpecificScale: 2, StandardCode: 'EUR' },
      JPY: { Text: 'Japanese yen', UnitSpecificScale: 0, StandardCode: 'JPY' },
    })
    expect(units).toEqual(currencies)
    expect(units).not.toBe(currencies)
    expect(requests).toHaveLength(2)
    expect(requests[1]!.pathname).toBe('/odata/Currencies')
    expect(requests[1]!.searchParams.get('$skip')).toBe('0')
    expect(requests[1]!.searchParams.get('$top')).toBe('5000')
    expect(requestHeaders[1]!.get('X-Tenant')).toBe('sales')

    delete currencies!.EUR
    expect(await metadata.requestCurrencyCodes()).toMatchObject({ EUR: { Text: 'Euro' } })
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('returns null for absent V2 code list annotations and rejects unsupported code list metadata', async () => {
    const plainModel = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async () => new Response(v2KeyMetadata, { headers: { 'content-type': 'application/xml' } }),
    })
    await expect(plainModel.getMetaModel().requestCurrencyCodes()).resolves.toBeNull()

    const unsupportedMetadata = v2CodeListMetadata.replace('String="./$metadata"', 'String="https://other.test/$metadata"')
    const unsupportedModel = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async () => new Response(unsupportedMetadata, { headers: { 'content-type': 'application/xml' } }),
    })
    await expect(unsupportedModel.getMetaModel().requestCurrencyCodes()).rejects.toThrow('Url must be \'./$metadata\'')
  })

  it('bundles deferred SAP V2 value-list annotation requests for marked properties', async () => {
    const requests: URL[] = []
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(input.toString())
      requests.push(url)
      if (url.pathname.endsWith('/$metadata') && url.searchParams.has('sap-value-list'))
        return new Response(v2DynamicValueListAnnotations, { headers: { 'content-type': 'application/xml' } })
      if (url.pathname.endsWith('/$metadata'))
        return new Response(v2DynamicValueListMetadata, { headers: { 'content-type': 'application/xml' } })
      return new Response('', { status: 404 })
    })
    const model = createODataV2Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher })
    const metadata = model.getMetaModel()
    await metadata.loaded()
    const name = metadata.getMetaContext('/Products(1)/Name')!
    const category = metadata.getMetaContext('/Products(1)/Category')!

    const [nameValueLists, categoryValueLists] = await Promise.all([
      metadata.getODataValueLists(name),
      metadata.getODataValueLists(category),
    ])
    expect(nameValueLists).toMatchObject({ '': { CollectionPath: 'Names' } })
    expect(categoryValueLists).toMatchObject({ '': { CollectionPath: 'Categories' } })
    const valueListRequests = requests.filter(url => url.searchParams.has('sap-value-list'))
    expect(valueListRequests).toHaveLength(1)
    expect(valueListRequests[0]!.searchParams.get('sap-value-list')).toBe('Demo.Product/Category,Demo.Product/Name')
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('loads and merges V2 metadata and annotation documents in declaration order', async () => {
    const requests: Array<{ url: URL, headers: Headers, credentials?: RequestCredentials }> = []
    const fetcher = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(input.toString())
      requests.push({ url, headers: new Headers(init.headers), credentials: init.credentials })
      if (url.pathname.endsWith('/$metadata'))
        return new Response(v2AnnotationMetadata, { headers: { 'content-type': 'application/xml' } })
      if (url.pathname.endsWith('/annotations.xml'))
        return new Response(v2ExternalAnnotationXml, { headers: { 'content-type': 'application/xml' } })
      if (url.pathname.endsWith('/later.xml'))
        return new Response(v2LaterAnnotationXml, { headers: { 'content-type': 'application/xml' } })
      return new Response('', { status: 404 })
    })
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      annotationURI: ['/vocabularies/annotations.xml', '/vocabularies/later.xml'],
      credentials: 'include',
      headers: { 'X-Tenant': 'sales' },
      fetch: fetcher,
    })
    const loaded: Array<{ source: unknown, data: unknown, annotations: unknown }> = []
    const listener = {}
    const handler = (event: { getSource: () => unknown, getParameter: <T = unknown>(name: string) => T | undefined }, data?: unknown) => {
      loaded.push({ source: event.getSource(), data, annotations: event.getParameter('annotations') })
    }
    model.attachAnnotationsLoaded('annotation-listener-data', handler, listener)

    await model.metadataLoaded(true)
    const results = await model.annotationsLoaded()
    const annotations = model.getServiceAnnotations()
    const productAnnotations = annotations?.['Demo.Product'] as Record<string, unknown> | undefined

    expect(results).toHaveLength(3)
    expect(results.map(result => result instanceof Error ? 'error' : result.type)).toEqual(['xml', 'url', 'url'])
    expect(productAnnotations).toMatchObject({ 'Org.OData.Common.V1.Label': 'From later source' })
    expect(annotations?.propertyAnnotations?.['Demo.Product']?.Name).toEqual({ 'Org.OData.Common.V1.Label': 'Product name' })
    expect(annotations?.EntityContainer?.['Demo.Container']?.Products).toEqual({ 'Org.OData.Common.V1.Label': 'Products' })
    expect(productAnnotations?.['Org.OData.UI.V1.Facets']).toEqual([{
      RecordType: 'Org.OData.UI.V1.ReferenceFacet',
      Label: 'General',
    }])
    expect(annotations?.annotationReferences?.['Org.OData.Common.V1']).toBe('https://example.test/odata/vocabularies/common.xml')
    expect(loaded).toEqual([{ source: model, data: 'annotation-listener-data', annotations }])
    expect(requests).toHaveLength(3)
    expect(requests.slice(1).map(request => request.url.pathname)).toEqual([
      '/vocabularies/annotations.xml',
      '/vocabularies/later.xml',
    ])
    expect(requests.slice(1).every(request => request.headers.get('accept') === 'application/xml')).toBe(true)
    expect(requests.slice(1).every(request => request.headers.get('x-tenant') === 'sales')).toBe(true)
    expect(requests.slice(1).every(request => request.credentials === 'include')).toBe(true)

    model.detachAnnotationsLoaded(handler, listener)
  })

  it('lets metadata readiness resolve independently when annotation joining is disabled', async () => {
    let releaseAnnotation!: (response: Response) => void
    const annotationResponse = new Promise<Response>((resolve) => {
      releaseAnnotation = resolve
    })
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(input.toString())
      if (url.pathname.endsWith('/$metadata'))
        return new Response(v2AnnotationMetadata, { headers: { 'content-type': 'application/xml' } })
      return annotationResponse
    })
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      annotationURI: '/annotations.xml',
      loadAnnotationsJoined: false,
      fetch: fetcher,
    })
    const metadataLoads: unknown[] = []
    model.attachMetadataLoaded(event => metadataLoads.push(event.getParameter('metadata')))

    await expect(model.metadataLoaded(true)).resolves.toBeUndefined()
    expect(metadataLoads).toHaveLength(1)
    let annotationsFinished = false
    const annotationsLoaded = model.annotationsLoaded().then((result) => {
      annotationsFinished = true
      return result
    })
    await Promise.resolve()
    expect(annotationsFinished).toBe(false)

    releaseAnnotation(new Response(v2ExternalAnnotationXml, { headers: { 'content-type': 'application/xml' } }))
    await expect(annotationsLoaded).resolves.toHaveLength(2)
  })

  it('adds V2 annotation URLs and XML after initialization in call order', async () => {
    const requests: URL[] = []
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(input.toString())
      requests.push(url)
      if (url.pathname.endsWith('/$metadata'))
        return new Response(v2AnnotationMetadata, { headers: { 'content-type': 'application/xml' } })
      if (url.pathname.endsWith('/first.xml'))
        return new Response(v2ExternalAnnotationXml, { headers: { 'content-type': 'application/xml' } })
      if (url.pathname.endsWith('/second.xml'))
        return new Response(v2LaterAnnotationXml, { headers: { 'content-type': 'application/xml' } })
      return new Response('', { status: 404 })
    })
    const model = createODataV2Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher })
    const loadedResults: unknown[] = []
    model.attachAnnotationsLoaded(event => loadedResults.push(event.getParameter('result')))

    const urlResults = await model.addAnnotationUrl(['/first.xml', '/second.xml'])
    const firstXml = model.addAnnotationXML(v2ExternalAnnotationXml, true)
    const secondXml = model.addAnnotationXML(v2LaterAnnotationXml, true)
    const [firstXmlResults, secondXmlResults] = await Promise.all([firstXml, secondXml])

    expect(urlResults.map(result => result instanceof Error ? 'error' : result.data)).toEqual(['/first.xml', '/second.xml'])
    expect(firstXmlResults[0]).toMatchObject({ type: 'xml', xml: v2ExternalAnnotationXml })
    expect(secondXmlResults[0]).toMatchObject({ type: 'xml', xml: v2LaterAnnotationXml })
    expect((model.getServiceAnnotations()?.['Demo.Product'] as Record<string, unknown>)['Org.OData.Common.V1.Label']).toBe('From later source')
    expect(requests.map(url => url.pathname).sort()).toEqual(['/first.xml', '/odata/$metadata', '/second.xml'].sort())
    // The initial metadata and URL group emit loaded callbacks; both XML additions suppress only that callback.
    expect(loadedResults).toHaveLength(2)
  })

  it('reports partial annotation source failures while retaining successful annotations', async () => {
    const loaded: unknown[] = []
    const failed: unknown[] = []
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(input.toString())
      if (url.pathname.endsWith('/$metadata'))
        return new Response(v2AnnotationMetadata, { headers: { 'content-type': 'application/xml' } })
      if (url.pathname.endsWith('/valid.xml'))
        return new Response(v2ExternalAnnotationXml, { headers: { 'content-type': 'application/xml' } })
      return new Response('missing annotations', { status: 404, statusText: 'Not Found' })
    })
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      annotationURI: ['/valid.xml', '/missing.xml'],
      skipMetadataAnnotationParsing: true,
      fetch: fetcher,
    })
    model.attachAnnotationsLoaded(event => loaded.push(event.getParameter('result')))
    model.attachAnnotationsFailed(event => failed.push(event.getParameters()))

    await expect(model.metadataLoaded(true)).resolves.toBeUndefined()
    const results = await model.annotationsLoaded()

    expect(results).toHaveLength(2)
    expect(results[0]).toMatchObject({ type: 'url', data: '/valid.xml' })
    expect(results[1]).toBeInstanceOf(Error)
    const productAnnotations = model.getServiceAnnotations()?.['Demo.Product'] as Record<string, unknown> | undefined
    expect(productAnnotations).toMatchObject({ 'Org.OData.Common.V1.Label': 'From external source' })
    expect(productAnnotations?.['Org.OData.Common.V1.Label']).not.toBe('From metadata')
    expect(loaded).toHaveLength(1)
    expect(failed).toHaveLength(1)
    expect(failed[0]).toMatchObject({ statusCode: '404', statusText: 'Not Found', responseText: 'missing annotations' })
  })

  it('keeps metadata readiness available when all optional annotation sources fail', async () => {
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(input.toString())
      if (url.pathname.endsWith('/$metadata'))
        return new Response(v2AnnotationMetadata, { headers: { 'content-type': 'application/xml' } })
      return new Response('annotation source unavailable', { status: 503, statusText: 'Unavailable' })
    })
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      annotationURI: '/unavailable.xml',
      skipMetadataAnnotationParsing: true,
      fetch: fetcher,
    })
    const failures: Array<{ statusCode?: string, responseText?: string }> = []
    model.attachMetadataFailed(event => failures.push({
      statusCode: event.getParameter<string>('statusCode'),
      responseText: event.getParameter<string>('responseText'),
    }))

    await expect(model.metadataLoaded()).resolves.toBeUndefined()
    await expect(model.annotationsLoaded()).rejects.toMatchObject([expect.any(Error)])
    await expect(model.metadataLoaded(true)).rejects.toMatchObject([expect.any(Error)])
    expect(failures).toEqual([{ statusCode: '503', responseText: 'annotation source unavailable' }])
  })

  it('uses SAP V2 message scope only when the service supports BusinessObject scope', async () => {
    const requests: Array<{ url: URL, headers: Headers }> = []
    const fetcher = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(input.toString())
      requests.push({ url, headers: new Headers(init.headers) })
      if (url.pathname.endsWith('/$metadata'))
        return new Response(v2MessageScopeMetadata, { headers: { 'content-type': 'application/xml' } })
      return jsonResponse({ d: { results: [] } })
    })
    const model = createODataV2Model({ serviceUrl: 'https://example.test/odata', useBatch: false, fetch: fetcher })

    expect(model.getMessageScope()).toBe('RequestedObjects')
    model.setMessageScope('BusinessObject')
    await expect(model.messageScopeSupported()).resolves.toBe(true)
    await model.read('/Products')

    expect(requests.at(-1)?.headers.get('sap-message-scope')).toBe('BusinessObject')
  })

  it('omits BusinessObject scope for unsupported services and transient-only messages', async () => {
    const requests: Array<{ url: URL, headers: Headers }> = []
    const fetcher = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(input.toString())
      requests.push({ url, headers: new Headers(init.headers) })
      if (url.pathname.endsWith('/$metadata'))
        return new Response(v2KeyMetadata, { headers: { 'content-type': 'application/xml' } })
      return jsonResponse({ d: { results: [] } })
    })
    const unsupportedModel = createODataV2Model({ serviceUrl: 'https://example.test/odata', useBatch: false, fetch: fetcher })
    unsupportedModel.setMessageScope('BusinessObject')
    await expect(unsupportedModel.messageScopeSupported()).resolves.toBe(false)
    await unsupportedModel.read('/Products')
    expect(requests.at(-1)?.headers.has('sap-message-scope')).toBe(false)

    requests.length = 0
    const transientModel = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      useBatch: false,
      headers: { 'sap-messages': 'transientOnly' },
      fetch: async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const url = new URL(input.toString())
        requests.push({ url, headers: new Headers(init.headers) })
        if (url.pathname.endsWith('/$metadata'))
          return new Response(v2MessageScopeMetadata, { headers: { 'content-type': 'application/xml' } })
        return jsonResponse({ d: { results: [] } })
      },
    })
    transientModel.setMessageScope('BusinessObject')
    await expect(transientModel.messageScopeSupported()).resolves.toBe(true)
    await transientModel.read('/Products')
    expect(requests.at(-1)?.headers.get('sap-messages')).toBe('transientOnly')
    expect(requests.at(-1)?.headers.has('sap-message-scope')).toBe(false)
  })

  it('rejects unsupported SAP V2 message scope values', () => {
    const model = createODataV2Model({ serviceUrl: 'https://example.test/odata' })
    expect(() => model.setMessageScope('Invalid' as never)).toThrow('Unsupported message scope: Invalid')
  })

  it('keeps V2 metadataUrlParams separate from service URL parameters', async () => {
    const requests: URL[] = []
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(input.toString())
      requests.push(url)
      if (url.pathname.endsWith('/$metadata'))
        return new Response(v2KeyMetadata, { headers: { 'content-type': 'application/xml' } })
      return jsonResponse({ d: { ProductID: 1, Name: 'Keyboard' } })
    })
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata?url-only=yes',
      sapParams: { 'sap-language': 'EN' },
      metadataUrlParams: { 'sap-language': 'DE', 'metadata-only': 'yes' },
      serviceUrlParams: { 'sap-client': '100', 'data-only': 'yes' },
      fetch: fetcher,
    })

    await model.getMetadata()
    await model.read('/Products(1)')

    expect(requests[0]?.pathname).toBe('/odata/$metadata')
    expect(requests[0]?.searchParams.get('sap-language')).toBe('DE')
    expect(requests[0]?.searchParams.get('metadata-only')).toBe('yes')
    expect(requests[0]?.searchParams.has('sap-client')).toBe(false)
    expect(requests[0]?.searchParams.has('data-only')).toBe(false)
    expect(requests[0]?.searchParams.has('url-only')).toBe(false)
    expect(requests[1]?.pathname).toBe('/odata/Products(1)')
    expect(requests[1]?.searchParams.get('url-only')).toBe('yes')
    expect(requests[1]?.searchParams.get('sap-client')).toBe('100')
    expect(requests[1]?.searchParams.get('sap-language')).toBe('EN')
    expect(requests[1]?.searchParams.get('data-only')).toBe('yes')
    expect(requests[1]?.searchParams.has('metadata-only')).toBe(false)
  })

  it('retains unknown V2 metadata elements and attributes in datajs extensions', async () => {
    const metadataXml = `<?xml version="1.0"?>
<edmx:Edmx xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx" xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata" xmlns:edm="http://schemas.microsoft.com/ado/2008/09/edm" xmlns:vendor="urn:vendor" Version="1.0">
  <edmx:DataServices m:DataServiceVersion="2.0"><edm:Schema Namespace="Demo">
    <edm:EntityType Name="Product" vendor:kind="catalogue"><edm:Key><edm:PropertyRef Name="ID" /></edm:Key><edm:Property Name="ID" Type="Edm.String" /><vendor:VendorNote key="note">preserved</vendor:VendorNote></edm:EntityType>
  </edm:Schema></edmx:DataServices>
</edmx:Edmx>`
    const fetcher = vi.fn(async () => new Response(metadataXml, { headers: { 'content-type': 'application/xml' } }))
    const model = createODataV2Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher })

    await model.metadataLoaded(true)
    const product = model.getServiceMetadata()?.dataServices?.schema?.[0]?.entityType?.[0]

    expect(product?.extensions).toContainEqual({ name: 'kind', value: 'catalogue', namespace: 'urn:vendor' })
    expect(product?.extensions).toContainEqual({
      name: 'VendorNote',
      value: 'preserved',
      namespace: 'urn:vendor',
      attributes: [{ name: 'key', value: 'note', namespace: null }],
      children: [],
    })
  })

  it('creates V2 keys from metadata and gets canonical keys from contexts, entities, and URIs', async () => {
    const fetcher = vi.fn(async () => new Response(v2KeyMetadata, { headers: { 'content-type': 'application/xml' } }))
    const model = createODataV2Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher })

    expect(() => model.createKey('Products', { ProductID: 1 })).toThrow('requires loaded service metadata')
    await model.getMetadata()

    expect(model.createKey('Products', { ProductID: 4711 })).toBe('Products(4711)')
    expect(model.createKey('/OrderDetails', { ProductID: 2, OrderID: 1 })).toBe('/OrderDetails(OrderID=1,ProductID=2)')
    expect(model.createKey('Customers', { CustomerID: String.raw`/?'+` })).toBe(String.raw`Customers('%2F%3F''%2B')`)
    expect(model.createKey('GuidEntries', { ID: '01234567-89ab-cdef-0123-456789abcdef' })).toBe('GuidEntries(guid\'01234567-89ab-cdef-0123-456789abcdef\')')
    expect(model.createKey('DecimalEntries', { ID: '12.30' })).toBe('DecimalEntries(12.30m)')
    expect(model.createKey('LongEntries', { ID: '9007199254740993' })).toBe('LongEntries(9007199254740993l)')
    expect(model.createKey('DateTimeEntries', { ID: new Date('2024-05-06T07:08:09.123Z') })).toBe('DateTimeEntries(datetime\'2024-05-06T07%3A08%3A09.123\')')
    expect(model.createKey('DateTimeOffsetEntries', { ID: new Date('2024-05-06T07:08:09.123Z') })).toBe('DateTimeOffsetEntries(datetimeoffset\'2024-05-06T07%3A08%3A09.123Z\')')
    expect(model.createKey('TimeEntries', { ID: { ms: 3_723_000 } })).toBe('TimeEntries(time\'PT01H02M03S\')')
    expect(() => model.createKey('Products', {})).toThrow('Key property "ProductID" is missing in object!')
    expect(() => model.createKey('Unknown', {})).toThrow('Could not find entity type of collection "Unknown" in service metadata!')

    const context = new ODataContext('/Products(4711)', { ProductID: 4711 })
    const entity = { ProductID: 4711, __metadata: { uri: 'https://example.test/odata/Products(4711)' } }
    expect(model.getKey(context)).toBe('Products(4711)')
    expect(model.getKey(entity)).toBe('Products(4711)')
    expect(model.getKey('https://example.test/odata/Products(4711)?$format=json')).toBe('Products(4711)')
    expect(model.getKey({ __metadata: { uri: 'https://example.test/odata/Customers(\'%2f%3f\'\'%2b\')' } })).toBe('Customers(\'%2F%3F\'\'%2B\')')
    expect(model.getKey({})).toBeUndefined()
  })

  it('reads V2 ETags from entity data and loaded binding contexts', async () => {
    const entity = {
      ID: 4711,
      Category: { ID: 7, __metadata: { etag: 'W/"category-7"' } },
      __metadata: { uri: 'Products(4711)', etag: 'W/"product-4711"' },
    }
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async () => jsonResponse({ d: entity }),
    })
    const binding = model.bindContext('/Products(4711)')
    await binding.ready
    const context = binding.getBoundContext()!

    expect(model.getETag(context.getObject())).toBe('W/"product-4711"')
    expect(model.getETag('/Products(4711)')).toBe('W/"product-4711"')
    expect(model.getETag('/Products(4711)/Category')).toBe('W/"category-7"')
    expect(model.getETag('Category', context)).toBe('W/"category-7"')
    expect(model.getETag(undefined, context)).toBe('W/"product-4711"')
    expect(model.getETag({ ID: 1 })).toBeNull()
    expect(model.getETag('/Missing')).toBeNull()
  })

  it('changes V4 context binding query parameters and defers them while suspended', async () => {
    const requests: URL[] = []
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async (input: RequestInfo | URL) => {
        requests.push(new URL(input.toString()))
        return jsonResponse({ ID: 1, Name: 'Loaded' })
      },
    })
    const initialParameters = { $select: ['ID'] }
    const binding = model.bindContext('/Products(1)', initialParameters)
    await binding.ready
    expect(requests[0]?.searchParams.get('$select')).toBe('ID')

    await binding.changeParameters({ $select: ['ID', 'Name'], $expand: 'Category', $top: 5 })
    expect(initialParameters.$select).toEqual(['ID'])
    expect(requests).toHaveLength(2)
    expect(requests[1]?.searchParams.get('$select')).toBe('ID,Name')
    expect(requests[1]?.searchParams.get('$expand')).toBe('Category')
    expect(requests[1]?.searchParams.get('$top')).toBe('5')

    await binding.changeParameters({ $select: ['ID', 'Name'] })
    expect(requests).toHaveLength(2)
    await binding.changeParameters({ $expand: undefined })
    expect(requests).toHaveLength(3)
    expect(requests[2]?.searchParams.has('$expand')).toBe(false)

    binding.suspend()
    await binding.changeParameters({ $filter: 'ID eq 1' })
    expect(requests).toHaveLength(3)
    binding.resume()
    await vi.waitFor(() => expect(requests).toHaveLength(4))
    expect(requests[3]?.searchParams.get('$filter')).toBe('ID eq 1')
    await vi.waitFor(() => expect(binding.getBoundContext()?.getProperty('Name')).toBe('Loaded'))
    binding.destroy()
  })

  it('rejects V4 context parameter changes for a relative binding under a transient context', async () => {
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async () => jsonResponse({ ID: 1, Name: 'Loaded' }),
    })
    const transientParent = new ODataContext('Products($uid=1)', { ID: 1 }, false, true)
    const binding = model.bindContext('Details', {}, transientParent)
    await binding.ready

    expect(() => binding.changeParameters({ $select: 'ID' })).toThrow('relative to a transient context')
    expect(() => binding.changeParameters({})).toThrow('relative to a transient context')
    binding.destroy()
  })

  it('does not expose V4 context parameter changes through an OData V2 binding', async () => {
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async () => jsonResponse({ d: { ID: 1 } }),
    })
    const binding = model.bindContext('/Products(1)')
    await binding.ready

    expect(() => binding.changeParameters({ $select: 'ID' })).toThrow('V2 context bindings do not support')
    binding.destroy()
  })

  it('suspends V4 root context bindings and defers refreshes until resume', async () => {
    const requestPaths: string[] = []
    let readCount = 0
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async (input) => {
        requestPaths.push(new URL(input.toString()).pathname)
        readCount++
        return jsonResponse({ ID: 1, Name: `Loaded ${readCount}` })
      },
    })
    const binding = model.bindContext('/Products(1)')
    await binding.ready
    expect(requestPaths).toEqual(['/odata/Products(1)'])

    expect(binding.suspend()).toBe(binding)
    expect(binding.isSuspended()).toBe(true)
    await expect(binding.requestObject()).rejects.toThrow('suspended OData V4 context binding')
    await expect(binding.refresh()).resolves.toEqual({ ID: 1, Name: 'Loaded 1' })
    expect(requestPaths).toHaveLength(1)
    expect(() => binding.suspend()).toThrow('already suspended')

    expect(binding.resume()).toBe(binding)
    expect(binding.isSuspended()).toBe(false)
    await vi.waitFor(() => expect(requestPaths).toHaveLength(2))
    await vi.waitFor(() => expect(binding.getBoundContext()?.getProperty('Name')).toBe('Loaded 2'))
    expect(() => binding.resume()).toThrow('not suspended')

    const relative = model.bindContext('Category', {}, binding.getBoundContext())
    await relative.ready
    expect(() => relative.suspend()).toThrow('relative OData V4 context binding')
    expect(() => relative.resume()).toThrow('relative OData V4 context binding')
    expect(relative.isSuspended()).toBe(false)
    relative.destroy()
    binding.destroy()
  })

  it('rejects suspending a V4 context binding while changes are queued', async () => {
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      updateGroupId: 'changes',
      csrfToken: 'test-token',
      fetch: async input => new URL(input.toString()).pathname.endsWith('/$batch')
        ? batchResponse()
        : jsonResponse({ ID: 1, Name: 'Loaded' }),
    })
    const binding = model.bindContext('/Products(1)')
    await binding.ready
    const update = model.update('/Products(1)', { Name: 'Pending' }, { groupId: 'changes' })

    expect(model.hasPendingChanges('changes')).toBe(true)
    expect(() => binding.suspend()).toThrow('while changes are pending')
    expect(() => binding.changeParameters({ $select: 'ID' })).toThrow('due to pending changes')
    await model.submitBatch('changes')
    await update
    binding.destroy()
  })

  it.each(['inFlightChanges', '$direct'])('rejects V4 context parameter changes while a PATCH request is in flight (%s group)', async (groupId) => {
    let resolveWrite!: (response: Response) => void
    let markWriteStarted!: () => void
    const writeStarted = new Promise<void>((resolve) => {
      markWriteStarted = resolve
    })
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      updateGroupId: groupId,
      csrfToken: 'test-token',
      fetch: async (_input, init) => {
        if ((init?.method ?? 'GET') !== 'GET') {
          markWriteStarted()
          return await new Promise<Response>((resolve) => {
            resolveWrite = resolve
          })
        }
        return jsonResponse({ ID: 1, Name: 'Loaded' })
      },
    })
    const binding = model.bindContext('/Products(1)')
    await binding.ready

    const update = model.update('/Products(1)', { Name: 'Pending' }, { groupId })
    const submission = groupId === '$direct' ? Promise.resolve() : model.submitBatch(groupId)
    await writeStarted

    expect(model.hasPendingChanges(groupId)).toBe(true)
    expect(binding.hasPendingChanges()).toBe(true)
    expect(() => binding.changeParameters({ $select: 'ID' })).toThrow('due to pending changes')

    resolveWrite(groupId === '$direct' ? new Response(null, { status: 204 }) : batchResponse())
    await Promise.all([submission, update])
    expect(model.hasPendingChanges(groupId)).toBe(false)
    expect(binding.hasPendingChanges()).toBe(false)
    binding.destroy()
  })

  it('lets V2 relative context bindings defer parent changes while suspended', async () => {
    const requestPaths: string[] = []
    let readCount = 0
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      tokenHandling: false,
      fetch: async (input) => {
        requestPaths.push(new URL(input.toString()).pathname)
        readCount++
        return jsonResponse({ d: { ID: readCount, Name: `Loaded ${readCount}` } })
      },
    })
    const firstParent = new ODataContext('/Products(1)', { ID: 1 })
    const nextParent = new ODataContext('/Products(2)', { ID: 2 })
    const binding = model.bindContext('Details', {}, firstParent)
    await binding.ready
    expect(requestPaths).toEqual(['/odata/Products(1)/Details'])

    binding.suspend().suspend()
    expect(binding.isSuspended()).toBe(true)
    await expect(binding.setParentContext(nextParent)).resolves.toBeUndefined()
    await expect(binding.refresh()).resolves.toBeUndefined()
    expect(requestPaths).toHaveLength(1)

    expect(binding.resume()).toBe(binding)
    await vi.waitFor(() => expect(requestPaths).toHaveLength(2))
    await vi.waitFor(() => expect(binding.getBoundContext()?.getPath()).toBe('Products(2)/Details'))
    expect(binding.getBoundContext()?.getProperty('Name')).toBe('Loaded 2')
    expect(binding.isSuspended()).toBe(false)
    expect(binding.resume()).toBe(binding)
    binding.destroy()
  })

  it('matches SAP Binding path, context, and resolution state for relative bindings', async () => {
    const requestPaths: string[] = []
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async (input) => {
        requestPaths.push(new URL(input.toString()).pathname)
        return jsonResponse({ ID: requestPaths.length })
      },
    })
    const root = model.bindContext('/Products(1)')
    expect(root.getPath()).toBe('/Products(1)')
    expect(root.getContext()).toBeUndefined()
    expect(root.getModel()).toBe(model)
    expect(root.getResolvedPath()).toBe('/Products(1)')
    expect(root.isRelative()).toBe(false)
    expect(root.isResolved()).toBe(true)
    await root.ready
    expect(root.isInitial()).toBe(false)

    const relative = model.bindContext('Details')
    expect(relative.getPath()).toBe('Details')
    expect(relative.isRelative()).toBe(true)
    expect(relative.isResolved()).toBe(false)
    expect(relative.getResolvedPath()).toBeUndefined()
    await relative.ready
    expect(requestPaths).toEqual(['/odata/Products(1)'])

    const parent = root.getBoundContext()!
    await relative.setParentContext(parent)
    expect(relative.getContext()).toBe(parent)
    expect(relative.getResolvedPath()).toBe('/Products(1)/Details')
    expect(relative.isResolved()).toBe(true)
    expect(requestPaths).toEqual(['/odata/Products(1)', '/odata/Products(1)/Details'])
    relative.destroy()
    root.destroy()

    const v2Paths: string[] = []
    const v2 = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async (input) => {
        v2Paths.push(new URL(input.toString()).pathname)
        return jsonResponse({ d: { ID: v2Paths.length } })
      },
    })
    const v2Relative = v2.bindContext('Details')
    expect(v2Relative.isRelative()).toBe(true)
    expect(v2Relative.isResolved()).toBe(false)
    await v2Relative.ready
    expect(v2Paths).toEqual([])
    await v2Relative.setParentContext(new ODataContext('/Products(2)', { ID: 2 }))
    expect(v2Relative.getResolvedPath()).toBe('/Products(2)/Details')
    expect(v2Paths).toEqual(['/odata/Products(2)/Details'])
    v2Relative.destroy()
  })

  it('fires SAP context binding change and request lifecycle events with listener context', async () => {
    let readCount = 0
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async () => {
        readCount++
        if (readCount === 2)
          return jsonResponse({ error: { message: { value: 'Unavailable' } } }, 503)
        return jsonResponse({ ID: readCount })
      },
    })
    const binding = model.bindContext<{ ID: number }>('/Products(1)')
    const listener = { events: [] as string[] }
    const changes: Array<{ id: string, reason: string | undefined }> = []
    const received: Array<{ data: unknown, error: Error | undefined }> = []
    const onChange = function (this: typeof listener, event: ODataContextBindingEvent<{ ID: number }>) {
      this.events.push(event.getId())
      changes.push({ id: event.getId(), reason: event.getParameter<string>('reason') })
    }
    const onRequested = (event: ODataContextBindingEvent<{ ID: number }>) => {
      expect(event.getSource()).toBe(binding)
      expect(event.getId()).toBe('dataRequested')
    }
    const onReceived = (event: ODataContextBindingEvent<{ ID: number }>) => {
      received.push({
        data: event.getParameter('data'),
        error: event.getParameter<Error>('error'),
      })
    }
    binding.attachChange(onChange, listener)
      .attachDataRequested(onRequested)
      .attachDataReceived(onReceived)
    await binding.ready
    expect(changes).toEqual([{ id: 'change', reason: 'Context' }])
    expect(received[0]?.data).toEqual({ ID: 1 })

    await expect(binding.refresh()).rejects.toThrow('Unavailable')
    expect(listener.events).toEqual(['change'])
    expect(received[1]?.error).toBeInstanceOf(Error)
    expect(received[1]?.data).toBeUndefined()

    binding.detachChange(onChange, listener)
    await binding.refresh()
    expect(changes).toHaveLength(1)
    expect(received[2]?.data).toEqual({ ID: 3 })
    binding.destroy()
  })

  it('replaces V2 model headers while keeping SAP-managed headers private', async () => {
    const requests: Array<{ path: string, headers: Headers }> = []
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input.toString())
      requests.push({ path: url.pathname, headers: new Headers(init?.headers) })
      if (url.pathname.endsWith('/$metadata')) {
        return new Response('<edmx:Edmx />', {
          headers: { 'content-type': 'application/xml', 'x-csrf-token': 'metadata-token' },
        })
      }
      return jsonResponse({ d: { ID: 1 } })
    })
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      headers: {
        'myCustomHeader1': 'value1',
        'myCustomHeader2': '4.555',
        'Accept': 'text/plain',
        'X-CSRF-Token': 'constructor-token',
      },
      csrfToken: 'configured-token',
      fetch: fetcher,
    })

    expect(model.getHeaders()).toMatchObject({
      'myCustomHeader1': 'value1',
      'myCustomHeader2': '4.555',
      'Accept': 'application/json',
      'DataServiceVersion': '2.0',
      'MaxDataServiceVersion': '2.0',
      'x-csrf-token': 'configured-token',
    })

    model.setHeaders({
      'myCustomHeader1': '666',
      'MyCustomHeader2': 'blubb',
      'TesT': 'new Header',
      'ACCEPT': 'text/plain',
      'X-CSRF-Token': 'caller-token',
      'DataServiceVersion': '3.0',
    })
    const replaced = model.getHeaders()
    expect(replaced).toMatchObject({
      'myCustomHeader1': '666',
      'MyCustomHeader2': 'blubb',
      'TesT': 'new Header',
      'Accept': 'application/json',
      'DataServiceVersion': '2.0',
      'MaxDataServiceVersion': '2.0',
      'x-csrf-token': 'configured-token',
    })
    expect(replaced).not.toHaveProperty('myCustomHeader2')
    expect(replaced).not.toHaveProperty('ACCEPT')

    replaced.TesT = 'local mutation'
    expect(model.getHeaders().TesT).toBe('new Header')

    await model.read('/Products(1)')
    expect(requests[0]?.headers.get('mycustomheader1')).toBe('666')
    expect(requests[0]?.headers.get('mycustomheader2')).toBe('blubb')
    expect(requests[0]?.headers.get('test')).toBe('new Header')
    expect(requests[0]?.headers.get('accept')).toBe('application/json')
    expect(requests[0]?.headers.get('dataserviceversion')).toBe('2.0')
    expect(requests[0]?.headers.get('maxdataserviceversion')).toBe('2.0')
    expect(requests[0]?.headers.get('x-csrf-token')).toBe('configured-token')

    await model.getMetadata()
    const metadataRequest = requests.find(request => request.path.endsWith('/$metadata'))!
    expect(metadataRequest.headers.get('mycustomheader1')).toBe('666')
    expect(metadataRequest.headers.get('accept')).toBe('application/xml')
    expect(metadataRequest.headers.get('x-csrf-token')).toBe('Fetch')
    expect(model.getHeaders()['x-csrf-token']).toBe('metadata-token')

    model.setHeaders(null)
    expect(model.getHeaders()).toEqual({
      'Accept': 'application/json',
      'DataServiceVersion': '2.0',
      'MaxDataServiceVersion': '2.0',
      'x-csrf-token': 'metadata-token',
    })
    await model.read('/Categories(1)')
    expect(requests.at(-1)?.headers.has('mycustomheader1')).toBe(false)
    expect(requests.at(-1)?.headers.get('x-csrf-token')).toBe('metadata-token')
  })

  it('reduces CSDL bound-operation binding parameters like the OpenUI5 metadata model', () => {
    const operationPath = '/As(1)/reduce.path.Action(...)/$Parameter/_it/Value'
    expect(getODataV4PathReductions(operationPathMetadata, operationPath, '/As(1)')).toEqual([
      operationPath,
      '/As(1)/Value',
    ])

    const nestedPath = '/As(1)/reduce.path.Action(...)/$Parameter/_it/AtoB/BtoA/Value'
    expect(getODataV4PathReductions(operationPathMetadata, nestedPath, '/As(1)')).toEqual(expect.arrayContaining([
      nestedPath,
      '/As(1)/reduce.path.Action(...)/$Parameter/_it/Value',
      '/As(1)/AtoB/BtoA/Value',
      '/As(1)/Value',
    ]))

    const ambiguousOverload = '/Ds(1)/reduce.path.Function(...)/$Parameter/_it/Value'
    expect(getODataV4PathReductions(operationPathMetadata, ambiguousOverload, '/Ds(1)')).toEqual([ambiguousOverload])

    const collectionBindingParameter = '/Bs(1)/reduce.path.Action(...)/$Parameter/_it/Value'
    expect(getODataV4PathReductions(operationPathMetadata, collectionBindingParameter, '/Bs(1)')).toEqual([
      collectionBindingParameter,
      '/Bs(1)/Value',
    ])

    const numericIndex = '/As(1)/AtoDs/-2/DtoA/Value'
    expect(getODataV4PathReductions(operationPathMetadata, numericIndex, '/As(1)')).toEqual([
      numericIndex,
      '/As(1)/Value',
    ])

    const castPath = '/As(1)/AtoB/BtoA/#R.ExtendedA/Extra'
    expect(getODataV4PathReductions(operationPathMetadata, castPath, '/As(1)')).toEqual([
      castPath,
      '/As(1)/#R.ExtendedA/Extra',
    ])

    const annotationPath = '/As(1)/AtoDs(2)/DtoA/Value@Common.Label'
    expect(getODataV4PathReductions(operationPathMetadata, annotationPath, '/As(1)')).toEqual([
      annotationPath,
      '/As(1)/Value@Common.Label',
    ])

    const baseBoundedPath = '/As(1)/AtoB/BtoA/Value'
    expect(getODataV4PathReductions(operationPathMetadata, baseBoundedPath, '/As(1)/AtoB')).toEqual([baseBoundedPath])
  })

  it('executes OData V2 function imports with URL parameters and d-envelope decoding', async () => {
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(input.toString())
      expect(url.pathname).toBe('/odata/GetProductDefaults')
      expect(url.searchParams.get('Category')).toBe('\'Hardware\'')
      expect(url.searchParams.get('$format')).toBe('json')
      return jsonResponse({ d: { Name: 'Default product', Quantity: 1 } })
    })
    const model = createODataV2Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher })

    await expect(model.callFunction('/GetProductDefaults', { Category: '\'Hardware\'' })).resolves.toEqual({ Name: 'Default product', Quantity: 1 })
  })

  it('supports POST V2 function imports and rejects POST for V4 functions', async () => {
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input.toString())
      expect(url.pathname).toBe('/odata/CalculateProductDefaults')
      expect(url.searchParams.get('Category')).toBe('\'Hardware\'')
      expect(new Headers(init?.headers).get('x-csrf-token')).toBe('csrf-test-token')
      expect(init?.method).toBe('POST')
      return jsonResponse({ d: { Quantity: 2 } })
    })
    const v2 = createODataV2Model({ serviceUrl: 'https://example.test/odata', csrfToken: 'csrf-test-token', fetch: fetcher })

    await expect(v2.callFunction('/CalculateProductDefaults', { Category: '\'Hardware\'' }, { method: 'POST' })).resolves.toEqual({ Quantity: 2 })
    expect(fetcher).toHaveBeenCalledTimes(1)

    const v4 = createODataV4Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher })
    await expect(v4.executeFunction('/Products(1)/Example.CalculateDefaults()', undefined, { method: 'POST' })).rejects.toThrow('OData V4 functions must be executed with GET.')
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('executes OData V4 functions as GET resource paths and supports query options', async () => {
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(input.toString())
      expect(url.pathname).toBe('/odata/Products(1)/Example.GetDiscountDefaults(Category=%27Hardware%27)')
      expect(url.searchParams.get('$select')).toBe('Discount,Reason')
      return jsonResponse({ Discount: 10, Reason: 'Seasonal' })
    })
    const model = createODataV4Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher })

    await expect(model.executeFunction('/Products(1)/Example.GetDiscountDefaults(Category=%27Hardware%27)', { $select: 'Discount,Reason' })).resolves.toEqual({ Discount: 10, Reason: 'Seasonal' })
  })

  it('requests OData V4 side effects by path expression and merges partial entities', async () => {
    const requests: URL[] = []
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async (input: RequestInfo | URL) => {
        const url = new URL(input.toString())
        requests.push(url)
        if (url.searchParams.has('$select') || url.searchParams.has('$expand'))
          return jsonResponse({ Price: 12, Supplier: { Name: 'Updated supplier' } })
        return jsonResponse({ ID: 1, Name: 'Local name', Price: 10, Supplier: { Name: 'Old supplier', City: 'Berlin' } })
      },
    })
    const binding = model.bindContext('/Products(1)')
    await binding.ready
    const context = binding.getBoundContext()!

    await binding.requestSideEffects([
      { $PropertyPath: 'Price' },
      { $NavigationPropertyPath: 'Supplier' },
    ], '$direct')

    expect(requests[1]?.pathname).toBe('/odata/Products(1)')
    expect(requests[1]?.searchParams.get('$select')).toBe('Price')
    expect(requests[1]?.searchParams.get('$expand')).toBe('Supplier')
    expect(context.getObject()).toEqual({
      ID: 1,
      Name: 'Local name',
      Price: 12,
      Supplier: { Name: 'Updated supplier', City: 'Berlin' },
    })
    await context.requestSideEffects([null], '$direct')
    expect(requests[2]?.search).toBe('')
    await expect(context.requestSideEffects([{ $PropertyPath: 'Details/*/Name' }], '$direct')).rejects.toThrow('Invalid OData side-effect path expression')
  })

  it('exposes side-effect requests on V4 context bindings only after a context resolves', async () => {
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async () => jsonResponse({ ID: 1 }),
    })
    const binding = model.bindContext('/Products(1)')

    expect(() => binding.requestSideEffects(['Price'])).toThrow('requires a resolved bound context')
    await binding.ready
    await expect(binding.requestSideEffects(['Price'], '$direct')).resolves.toBeUndefined()
    binding.destroy()

    const v2Model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async () => jsonResponse({ d: { ID: 1 } }),
    })
    const v2Binding = v2Model.bindContext('/Products(1)')
    await v2Binding.ready
    expect(() => v2Binding.requestSideEffects(['Price'])).toThrow('V2 context bindings do not support')
    v2Binding.destroy()
  })

  it('submits side-effect reads in the V4 update group after its pending changes', async () => {
    const requests: Array<{ url: URL, init?: RequestInit }> = []
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      csrfToken: 'csrf-test-token',
      fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(input.toString())
        requests.push({ url, init })
        if (url.pathname.endsWith('/$batch'))
          return updateAndSideEffectsBatchResponse({ Price: 12 })
        return jsonResponse({ ID: 1, Name: 'Before update', Price: 10 })
      },
    })
    const binding = model.bindContext('/Products(1)')
    await binding.ready
    const context = binding.getBoundContext()!

    const update = model.update('/Products(1)', { Name: 'After update' }, { groupId: '$auto' })
    const sideEffects = context.requestSideEffects(['Price'])
    await Promise.all([update, sideEffects])

    const batch = requests.find(request => request.url.pathname.endsWith('/$batch'))
    expect(requests.filter(request => request.url.pathname.endsWith('/$batch'))).toHaveLength(1)
    expect(String(batch?.init?.body)).toContain('PATCH Products(1) HTTP/1.1')
    expect(String(batch?.init?.body)).toContain('GET Products(1)?%24select=Price HTTP/1.1')
    expect(context.getObject()).toMatchObject({ Name: 'Before update', Price: 12 })
  })

  it('routes V4 model side effects to matching loaded root list and context bindings', async () => {
    const requests: URL[] = []
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async (input: RequestInfo | URL) => {
        const url = new URL(input.toString())
        requests.push(url)
        if (url.pathname.endsWith('/Products') && url.searchParams.has('$top')) {
          return jsonResponse({
            'value': [
              { '@odata.id': 'https://example.test/odata/Products(1)', 'ID': 1, 'Price': 1 },
              { '@odata.id': 'https://example.test/odata/Products(2)', 'ID': 2, 'Price': 2 },
            ],
            '@odata.count': 2,
          })
        }
        if (url.pathname.endsWith('/Products(1)') && url.searchParams.has('$select'))
          return jsonResponse({ Price: 10 })
        if (url.pathname.endsWith('/Products(2)') && url.searchParams.has('$select'))
          return jsonResponse({ Price: 20 })
        if (url.pathname.endsWith('/Products(1)'))
          return jsonResponse({ ID: 1, Price: 1 })
        throw new Error(`Unexpected request: ${url}`)
      },
    })
    const list = model.bindList('/Products')
    const listContexts = await list.requestContexts(0, 2)
    const entity = model.bindContext('/Products(1)')
    await entity.ready

    await model.requestSideEffects(['/Products/Price'], '$direct')

    expect(requests.filter(url => url.searchParams.get('$select') === 'Price').map(url => url.pathname)).toEqual([
      '/odata/Products(1)',
      '/odata/Products(2)',
      '/odata/Products(1)',
    ])
    expect(listContexts.map(context => context.getProperty('Price'))).toEqual([10, 20])
    expect(entity.getBoundContext()?.getProperty('Price')).toBe(10)
    list.destroy()
    entity.destroy()
  })

  it('submits model-level V4 side effects after pending changes in the update group', async () => {
    const requests: Array<{ url: URL, init?: RequestInit }> = []
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      csrfToken: 'csrf-test-token',
      fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(input.toString())
        requests.push({ url, init })
        if (url.pathname.endsWith('/$batch'))
          return updateAndSideEffectsBatchResponse({ Price: 12 })
        return jsonResponse({ ID: 1, Name: 'Before update', Price: 10 })
      },
    })
    const binding = model.bindContext('/Products(1)')
    await binding.ready
    const context = binding.getBoundContext()!

    const update = model.update('/Products(1)', { Name: 'After update' }, { groupId: '$auto' })
    const sideEffects = model.requestSideEffects(['/Products/Price'])
    await Promise.all([update, sideEffects])

    const batch = requests.find(request => request.url.pathname.endsWith('/$batch'))
    expect(requests.filter(request => request.url.pathname.endsWith('/$batch'))).toHaveLength(1)
    expect(String(batch?.init?.body)).toContain('PATCH Products(1) HTTP/1.1')
    expect(String(batch?.init?.body)).toContain('GET Products(1)?%24select=Price HTTP/1.1')
    expect(context.getObject()).toMatchObject({ Name: 'Before update', Price: 12 })
    binding.destroy()
  })

  it('routes container-qualified context side effects through root bindings and validates the CSDL container', async () => {
    const requests: URL[] = []
    const metadata = `<edmx:Edmx xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx" Version="4.0"><edmx:DataServices><Schema xmlns="http://docs.oasis-open.org/odata/ns/edm" Namespace="Example"><EntityContainer Name="Container"/></Schema></edmx:DataServices></edmx:Edmx>`
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async (input: RequestInfo | URL) => {
        const url = new URL(input.toString())
        requests.push(url)
        if (url.pathname.endsWith('/$metadata'))
          return new Response(metadata, { headers: { 'content-type': 'application/xml' } })
        if (url.pathname.endsWith('/Products') && url.searchParams.has('$top')) {
          return jsonResponse({ value: [
            { '@odata.id': 'https://example.test/odata/Products(1)', 'ID': 1, 'Price': 1 },
            { '@odata.id': 'https://example.test/odata/Products(2)', 'ID': 2, 'Price': 2 },
          ] })
        }
        if (url.pathname.endsWith('/Products(1)') && url.searchParams.has('$select'))
          return jsonResponse({ Price: 10 })
        if (url.pathname.endsWith('/Products(2)') && url.searchParams.has('$select'))
          return jsonResponse({ Price: 20 })
        throw new Error(`Unexpected request: ${url}`)
      },
    })
    const list = model.bindList('/Products')
    const contexts = await list.requestContexts(0, 2)

    await contexts[0]!.requestSideEffects(['/Example.Container/Products/Price'], '$direct')

    expect(requests.some(url => url.pathname.endsWith('/$metadata'))).toBe(true)
    expect(contexts.map(context => context.getProperty('Price'))).toEqual([10, 20])
    await expect(contexts[0]!.requestSideEffects(['/Other.Container/Products/Price'], '$direct')).rejects.toThrow('Absolute OData side-effect paths must start with \'/Example.Container/\'')
    list.destroy()
  })

  it('reduces relative V4 side-effect paths across reciprocal CSDL navigation partners', async () => {
    const requests: URL[] = []
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async (input: RequestInfo | URL) => {
        const url = new URL(input.toString())
        requests.push(url)
        if (url.pathname.endsWith('/$metadata'))
          return new Response(reciprocalNavigationMetadata, { headers: { 'content-type': 'application/xml' } })
        if (url.searchParams.has('$select'))
          return jsonResponse({ Note: 'Server-updated note' })
        return jsonResponse({ ID: 1, Note: 'Local note' })
      },
    })
    const binding = model.bindContext('/Orders(1)')
    await binding.ready
    const context = binding.getBoundContext()!

    await context.requestSideEffects([{ $PropertyPath: 'ToItems/ToOrder/Note' }], '$direct')

    expect(requests.some(url => url.pathname.endsWith('/$metadata'))).toBe(true)
    expect(requests.find(url => url.searchParams.has('$select'))?.searchParams.get('$select')).toBe('ToItems/ToOrder/Note,Note')
    expect(context.getProperty('Note')).toBe('Server-updated note')
    binding.destroy()
  })

  it('routes reciprocal side effects from a dependent context binding back to its root entity', async () => {
    const requests: URL[] = []
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async (input: RequestInfo | URL) => {
        const url = new URL(input.toString())
        requests.push(url)
        if (url.pathname.endsWith('/$metadata'))
          return new Response(reciprocalNavigationMetadata, { headers: { 'content-type': 'application/xml' } })
        if (url.pathname.endsWith('/Orders') && url.searchParams.has('$top')) {
          return jsonResponse({ value: [
            { '@odata.id': 'https://example.test/odata/Orders(1)', 'ID': 1, 'Note': 'Original order note' },
          ] })
        }
        if (url.pathname.endsWith('/Orders(1)/ToItems(2)') && url.searchParams.has('$select'))
          return jsonResponse({ ID: 2, ToOrder: { Note: 'Original order note' } })
        if (url.pathname.endsWith('/Orders(1)/ToItems(2)'))
          return jsonResponse({ '@odata.id': 'https://example.test/odata/Orders(1)/ToItems(2)', 'ID': 2 })
        if (url.pathname.endsWith('/Orders(1)') && url.searchParams.has('$select'))
          return jsonResponse({ Note: 'Updated order note' })
        throw new Error(`Unexpected request: ${url}`)
      },
    })
    const list = model.bindList('/Orders')
    const [order] = await list.requestContexts(0, 1)
    const itemBinding = model.bindContext('ToItems(2)', {}, order)
    await itemBinding.ready
    const item = itemBinding.getBoundContext()!

    await item.requestSideEffects([{ $PropertyPath: 'ToOrder/Note' }], '$direct')

    expect(requests.some(url => url.pathname.endsWith('/Orders(1)/ToItems(2)') && url.searchParams.get('$select') === 'ToOrder/Note')).toBe(true)
    expect(requests.some(url => url.pathname.endsWith('/Orders(1)') && url.searchParams.get('$select') === 'Note')).toBe(true)
    expect(order?.getProperty('Note')).toBe('Updated order note')
    itemBinding.destroy()
    list.destroy()
  })

  it('reduces absolute V4 model side-effect paths using reciprocal navigation metadata', async () => {
    const requests: URL[] = []
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async (input: RequestInfo | URL) => {
        const url = new URL(input.toString())
        requests.push(url)
        if (url.pathname.endsWith('/$metadata'))
          return new Response(reciprocalNavigationMetadata, { headers: { 'content-type': 'application/xml' } })
        if (url.pathname.endsWith('/Orders') && url.searchParams.has('$top')) {
          return jsonResponse({ value: [
            { '@odata.id': 'https://example.test/odata/Orders(1)', 'ID': 1, 'Note': 'Local note' },
          ] })
        }
        if (url.searchParams.has('$select'))
          return jsonResponse({ Note: 'Server-updated note' })
        throw new Error(`Unexpected request: ${url}`)
      },
    })
    const list = model.bindList('/Orders')
    const contexts = await list.requestContexts(0, 1)

    await model.requestSideEffects(['/Orders/ToItems/ToOrder/Note'], '$direct')

    expect(requests.some(url => url.pathname.endsWith('/$metadata'))).toBe(true)
    expect(requests.find(url => url.searchParams.has('$select'))?.searchParams.get('$select')).toBe('ToItems/ToOrder/Note,Note')
    expect(contexts[0]?.getProperty('Note')).toBe('Server-updated note')
    list.destroy()
  })

  it('validates V4 model side-effect paths and group IDs before touching bindings', async () => {
    const model = createODataV4Model({ serviceUrl: 'https://example.test/odata', fetch: vi.fn() })

    expect(() => model.requestSideEffects(['Products/Price'])).toThrow('absolute service path')
    expect(() => model.requestSideEffects(['/Products/Price'], 'invalid group')).toThrow('Invalid OData V4 group ID')
    await expect(model.requestSideEffects([], '$auto')).resolves.toBeUndefined()
  })

  it('loads bound SAP action defaults by CSDL signature and merges multi-selection values', async () => {
    expect(parseODataBoundActionDefaultValues(actionDefaultsMetadata, 'Example.SetDiscount')).toMatchObject({
      actionName: 'com.example.SetDiscount',
      functionName: 'com.example.GetDiscountDefaults',
      functionParameters: [{ name: 'Category', type: 'Edm.String', collection: false, enum: false }],
      returnProperties: ['Discount', 'Reason'],
    })
    const requests: URL[] = []
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async (input: RequestInfo | URL) => {
        const url = new URL(input.toString())
        requests.push(url)
        if (url.pathname.endsWith('/$metadata'))
          return new Response(actionDefaultsMetadata, { headers: { 'content-type': 'application/xml' } })
        expect(url.pathname).toContain('/com.example.GetDiscountDefaults(Category=\'Hardware\')')
        const discount = url.pathname.includes('Products(1)') ? 10 : 20
        return jsonResponse({ '@odata.context': '#com.example.ActionDefaults', 'Discount': discount, 'Reason': 'Common' })
      },
    })

    await expect(model.getBoundActionDefaultValues('Example.SetDiscount', 'Products(1)', { Category: 'Hardware' }, {
      existingValues: { Reason: 'Application default' },
    })).resolves.toEqual({ Discount: 10 })
    await expect(model.getBoundActionDefaultValues('com.example.SetDiscount', ['Products(1)', 'Products(2)'], { Category: 'Hardware' })).resolves.toEqual({ Reason: 'Common' })
    expect(requests.filter(url => url.pathname.endsWith('/$metadata'))).toHaveLength(1)
    expect(requests.filter(url => url.pathname.includes('.GetDiscountDefaults('))).toHaveLength(3)
  })

  it('uses the OData V4 collection shape and exposes reactive list state', async () => {
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(input.toString())
      expect(url.pathname).toBe('/odata/Products')
      expect(url.searchParams.get('$top')).toBe('2')
      expect(url.searchParams.get('$count')).toBe('true')
      expect(url.searchParams.get('$select')).toBe('ID,Name')
      return Number(url.searchParams.get('$skip')) === 0
        ? jsonResponse({ 'value': [{ ID: 1, Name: 'A' }, { ID: 2, Name: 'B' }], '@odata.count': 3 })
        : jsonResponse({ 'value': [{ ID: 3, Name: 'C' }], '@odata.count': 3 })
    })
    const model = createODataV4Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher })
    const scope = effectScope()
    const list = scope.run(() => useODataList(model, '/Products', { pageSize: 2, $select: ['ID', 'Name'] }))!
    await list.ready

    expect(model.version).toBe('4.0')
    expect(list.rows.value).toEqual([{ ID: 1, Name: 'A' }, { ID: 2, Name: 'B' }])
    expect(list.totalCount.value).toBe(3)
    expect(list.hasMore.value).toBe(true)
    expect(list.contexts.value[0].getProperty('Name')).toBe('A')
    await list.loadMore()
    expect(list.rows.value).toHaveLength(3)
    expect(list.contexts.value[2].getProperty('Name')).toBe('C')
    expect(list.hasMore.value).toBe(false)
    expect(fetcher).toHaveBeenCalledTimes(2)
    scope.stop()
  })

  it('uses a separate OData V2 count request by default', async () => {
    const urls: URL[] = []
    const fetcher = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(input.toString())
      urls.push(url)
      if (url.pathname.endsWith('/$count')) {
        expect(new Headers(init.headers).get('Accept')).toBe('text/plain')
        return new Response('1', { headers: { 'content-type': 'text/plain' } })
      }
      expect(url.searchParams.has('$inlinecount')).toBe(false)
      expect(url.searchParams.get('$format')).toBe('json')
      expect(url.searchParams.get('$select')).toBe('ID')
      expect(url.searchParams.get('$filter')).toBe(`(ID eq 'V2')`)
      return jsonResponse({ d: { results: [{ ID: 'V2' }], __count: '1' } })
    })
    const list = useODataList(createODataV2Model({ serviceUrl: 'https://example.test/odata/', fetch: fetcher }), 'Products', { select: ['ID'], filter: `ID eq 'V2'` })
    await list.ready

    expect(list.rows.value).toEqual([{ ID: 'V2' }])
    expect(list.totalCount.value).toBe(1)
    expect(urls.map(url => url.pathname)).toEqual(['/odata/Products/$count', '/odata/Products'])
    expect(urls[0]?.searchParams.has('$select')).toBe(false)
    expect(urls[0]?.searchParams.get('$filter')).toBe(`(ID eq 'V2')`)
    expect(urls[1]?.searchParams.has('$inlinecount')).toBe(false)
  })

  it('includes V2 custom query options in data and count requests but excludes projection options from count', async () => {
    const urls: URL[] = []
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async (input: RequestInfo | URL) => {
        const url = new URL(input.toString())
        urls.push(url)
        return url.pathname.endsWith('/$count')
          ? new Response('1', { headers: { 'content-type': 'text/plain' } })
          : jsonResponse({ d: { results: [{ ID: 1 }] } })
      },
    })
    const binding = model.bindList('/Products', {
      select: 'ID',
      expand: 'Category',
      filter: 'Status eq \'Active\'',
      custom: { tenant: 'demo', $unsupported: 'ignored' },
    })

    await binding.requestContexts(0, 1)

    const countRequest = urls.find(url => url.pathname.endsWith('/$count'))
    const dataRequest = urls.find(url => url.pathname.endsWith('/Products'))
    expect(countRequest?.searchParams.get('$filter')).toBe('(Status eq \'Active\')')
    expect(countRequest?.searchParams.get('tenant')).toBe('demo')
    expect(countRequest?.searchParams.has('$select')).toBe(false)
    expect(countRequest?.searchParams.has('$expand')).toBe(false)
    expect(countRequest?.searchParams.has('$unsupported')).toBe(false)
    expect(dataRequest?.searchParams.get('$select')).toBe('ID')
    expect(dataRequest?.searchParams.get('$expand')).toBe('Category')
    expect(dataRequest?.searchParams.get('$filter')).toBe('(Status eq \'Active\')')
    expect(dataRequest?.searchParams.get('tenant')).toBe('demo')
    expect(dataRequest?.searchParams.has('$unsupported')).toBe(false)
    binding.destroy()
  })

  it.each([
    { mode: 'Request' as const, separateCounts: 1, inlineCounts: 0, dataPages: 2 },
    { mode: 'Inline' as const, separateCounts: 0, inlineCounts: 1, dataPages: 2 },
    { mode: 'InlineRepeat' as const, separateCounts: 0, inlineCounts: 2, dataPages: 2 },
    { mode: 'Both' as const, separateCounts: 1, inlineCounts: 1, dataPages: 2 },
    { mode: 'None' as const, separateCounts: 0, inlineCounts: 0, dataPages: 4 },
  ])('implements OData V2 CountMode.$mode', async ({ mode, separateCounts, inlineCounts, dataPages }) => {
    const urls: URL[] = []
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      defaultCountMode: 'None',
      fetch: async (input: RequestInfo | URL) => {
        const url = new URL(input.toString())
        urls.push(url)
        if (url.pathname.endsWith('/$count'))
          return new Response('3', { headers: { 'content-type': 'text/plain' } })
        const start = Number(url.searchParams.get('$skip') ?? 0)
        const items = start < 3 ? [{ ID: start + 1 }] : []
        return jsonResponse({ d: {
          results: items,
          ...(url.searchParams.has('$inlinecount') ? { __count: '3' } : {}),
        } })
      },
    })
    const binding = model.bindList('/Products', { pageSize: 1, countMode: mode })

    await binding.requestContexts(0, 1)
    await binding.requestContexts(1, 1)
    if (mode === 'None') {
      await binding.requestContexts(2, 1)
      await binding.requestContexts(3, 1)
      expect(binding.length.value).toBe(3)
    }
    else {
      expect(binding.length.value).toBe(3)
    }

    expect(urls.filter(url => url.pathname.endsWith('/$count'))).toHaveLength(separateCounts)
    const dataUrls = urls.filter(url => url.pathname.endsWith('/Products'))
    expect(dataUrls).toHaveLength(dataPages)
    expect(dataUrls.filter(url => url.searchParams.get('$inlinecount') === 'allpages')).toHaveLength(inlineCounts)
    if (mode === 'Both') {
      expect(dataUrls.map(url => url.searchParams.get('$inlinecount') === 'allpages')).toEqual([true, false])
    }
    expect(dataUrls.every(url => url.searchParams.get('$format') === 'json')).toBe(true)
    binding.destroy()
  })

  it('captures the V2 model default count mode when each list binding is created', () => {
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      defaultCountMode: 'Inline',
      fetch: async () => jsonResponse({ d: { results: [] } }),
    })
    const existingBinding = model.bindList('/Products')

    expect(model.getDefaultCountMode()).toBe('Inline')
    model.setDefaultCountMode('InlineRepeat')
    const newBinding = model.bindList('/Products')

    expect(existingBinding.parameters.countMode).toBe('Inline')
    expect(newBinding.parameters.countMode).toBe('InlineRepeat')
    expect(model.getDefaultCountMode()).toBe('InlineRepeat')
    existingBinding.destroy()
    newBinding.destroy()
  })

  it('continues loading a V2 data page when the separate count request fails', async () => {
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async (input: RequestInfo | URL) => new URL(input.toString()).pathname.endsWith('/$count')
        ? new Response('{"error":{"message":{"value":"Count unavailable"}}}', { status: 503 })
        : jsonResponse({ d: { results: [{ ID: 1 }] } }),
    })
    const binding = model.bindList('/Products', { pageSize: 1 })

    await expect(binding.requestContexts(0, 1)).resolves.toMatchObject([{ object: { value: { ID: 1 } } }])
    expect(binding.error.value).toBeUndefined()
    expect(binding.length.value).toBeUndefined()
    binding.destroy()
  })

  it('reports SAP-compatible estimated and final lengths for OData V2 list bindings', async () => {
    let requestCount = 0
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      defaultCountMode: 'None',
      fetch: async () => requestCount++ === 0
        ? jsonResponse({ d: { results: [{ ID: 1 }, { ID: 2 }] } })
        : jsonResponse({ d: { results: [{ ID: 3 }] } }),
    })
    const binding = model.bindList('/Products', { pageSize: 2 })

    expect(binding.getLength()).toBe(0)
    expect(binding.isLengthFinal()).toBe(false)
    expect(binding.getCount()).toBeUndefined()
    await binding.requestContexts(0, 2)
    expect(binding.getLength()).toBe(4)
    expect(binding.isLengthFinal()).toBe(false)
    expect(binding.getCount()).toBeUndefined()

    await binding.requestContexts(2, 2)
    expect(binding.length.value).toBe(3)
    expect(binding.getLength()).toBe(3)
    expect(binding.isLengthFinal()).toBe(true)
    expect(binding.getCount()).toBe(3)
    binding.destroy()
  })

  it('excludes inactive created contexts from a final OData V2 count', async () => {
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      defaultCountMode: 'Inline',
      fetch: async () => jsonResponse({ d: { results: [{ ID: 1 }], __count: '1' } }),
    })
    const binding = model.bindList('/Products')

    await binding.requestContexts(0, 10)
    const inactive = binding.create({ ID: 2 }, { inactive: true })

    expect(inactive.isInactive()).toBe(true)
    expect(binding.isLengthFinal()).toBe(true)
    expect(binding.getLength()).toBe(2)
    expect(binding.getCount()).toBe(1)
    binding.destroy()
  })

  it('uses the OData V4 length estimate until a terminal continuation page arrives', async () => {
    let requestCount = 0
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async () => requestCount++ === 0
        ? jsonResponse({
            'value': [{ ID: 1 }, { ID: 2 }],
            '@odata.nextLink': 'https://example.test/odata/Products?$skip=2&$top=2',
          })
        : jsonResponse({ value: [{ ID: 3 }] }),
    })
    const binding = model.bindList('/Products', { pageSize: 2 })

    await binding.requestContexts(0, 2)
    expect(binding.getLength()).toBe(12)
    expect(binding.isLengthFinal()).toBe(false)
    expect(binding.getCount()).toBeUndefined()
    await binding.requestContexts(2, 2)
    expect(binding.length.value).toBe(3)
    expect(binding.getLength()).toBe(3)
    expect(binding.isLengthFinal()).toBe(true)
    expect(binding.getCount()).toBe(3)
    expect(binding.getHeaderContext()?.getProperty('$count')).toBe(3)
    binding.destroy()
  })

  it('exposes the OData V4 list header context and can request its count property', async () => {
    const requestedUrls: URL[] = []
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async (input: RequestInfo | URL) => {
        const url = new URL(input.toString())
        requestedUrls.push(url)
        if (url.pathname.endsWith('/$count'))
          return new Response('4', { status: 200, headers: { 'Content-Type': 'text/plain' } })
        return jsonResponse({
          'value': [{ ID: 1 }],
          '@odata.nextLink': 'https://example.test/odata/Products?$skip=1&$top=1',
        })
      },
    })
    const binding = model.bindList('/Products', { pageSize: 1 })

    const headerContext = binding.getHeaderContext()
    expect(headerContext).toBeDefined()
    expect(binding.getCount()).toBeUndefined()
    await expect(headerContext!.requestProperty('$count')).resolves.toBe(4)
    expect(headerContext!.getProperty('$count')).toBe(4)
    expect(binding.getCount()).toBe(4)
    expect(requestedUrls.map(url => url.pathname)).toEqual(['/odata/Products/$count'])

    await binding.refresh()
    expect(binding.getHeaderContext()?.getProperty('$count')).toBeUndefined()
    expect(binding.getCount()).toBeUndefined()

    binding.destroy()
  })

  it('requests an uncached primitive property from an OData V4 entity context', async () => {
    const requestedUrls: URL[] = []
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async (input: RequestInfo | URL) => {
        const url = new URL(input.toString())
        requestedUrls.push(url)
        if (url.pathname.endsWith('/Products(1)/Name'))
          return jsonResponse({ '@odata.context': 'https://example.test/odata/$metadata#Edm.String', 'value': 'Monitor' })
        if (url.pathname.endsWith('/Products(1)/Category'))
          return jsonResponse({ '@odata.context': 'https://example.test/odata/$metadata#Edm.String', 'value': 'Hardware' })
        if (url.pathname.endsWith('/Products(1)/Details'))
          return jsonResponse({ '@odata.context': 'https://example.test/odata/$metadata#Example.Details', 'value': 'nested', 'Code': 'A' })
        return jsonResponse({ ID: 1 })
      },
    })
    const binding = model.bindContext('/Products(1)', { $select: 'ID' })
    await binding.ready
    const context = binding.context.value!

    expect(context.getProperty('Name')).toBeUndefined()
    await expect(context.requestProperty('Name')).resolves.toBe('Monitor')
    expect(context.getProperty('Name')).toBe('Monitor')
    await expect(context.requestProperty(['Name', 'Category'])).resolves.toEqual(['Monitor', 'Hardware'])
    await expect(context.requestProperty('Details')).rejects.toThrow('not primitive')
    expect(requestedUrls.map(url => url.pathname)).toEqual([
      '/odata/Products(1)',
      '/odata/Products(1)/Name',
      '/odata/Products(1)/Category',
      '/odata/Products(1)/Details',
    ])

    binding.destroy()
  })

  it('returns cloned cached values from OData V4 context object APIs', async () => {
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async () => jsonResponse({ 'ID': 1, 'Details': { Name: 'Monitor' }, '@$ui5._': { internal: true } }),
    })
    const binding = model.bindContext('/Products(1)')
    await binding.ready
    const context = binding.context.value!

    const objectSnapshot = context.getObject() as { ID: number, Details: { Name: string } }
    expect(objectSnapshot).not.toBe(context.object.value)
    expect(objectSnapshot).not.toHaveProperty('@$ui5._')
    objectSnapshot!.Details.Name = 'Changed getObject root snapshot'
    const detailsSnapshot = context.getObject('Details') as { Name: string }
    expect(detailsSnapshot).not.toBe(context.object.value.Details)
    detailsSnapshot!.Name = 'Changed getObject path snapshot'

    const object = await context.requestObject<{ ID: number, Details: { Name: string } }>()
    expect(object).not.toHaveProperty('@$ui5._')
    object!.Details.Name = 'Changed root snapshot'
    const details = await context.requestObject<{ Name: string }>('Details')
    details!.Name = 'Changed path snapshot'

    expect(context.getProperty('Details/Name')).toBe('Monitor')
    await expect(context.requestObject('Missing')).resolves.toBeUndefined()
    binding.destroy()
  })

  it('defers OData V2 list refreshes until resume', async () => {
    const requests: URL[] = []
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      defaultCountMode: 'None',
      fetch: async (input: RequestInfo | URL) => {
        requests.push(new URL(input.toString()))
        return jsonResponse({ d: { results: [{ ID: requests.length }] } })
      },
    })
    const binding = model.bindList('/Products', { pageSize: 1 })
    await binding.requestContexts(0, 1)
    expect(requests).toHaveLength(1)

    expect(binding.suspend()).toBe(binding)
    expect(binding.isSuspended()).toBe(true)
    expect(binding.suspend()).toBe(binding)
    await binding.refresh()
    expect(requests).toHaveLength(1)

    expect(binding.resume()).toBe(binding)
    expect(binding.isSuspended()).toBe(false)
    await vi.waitFor(() => expect(requests).toHaveLength(2))
    await vi.waitFor(() => expect(binding.contexts.value[0]?.object.value).toEqual({ ID: 2 }))
    binding.destroy()
  })

  it('suspends OData V4 list requests and resumes with deferred query changes', async () => {
    const requests: URL[] = []
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async (input: RequestInfo | URL) => {
        requests.push(new URL(input.toString()))
        return jsonResponse({ value: [{ ID: 1 }] })
      },
    })
    const binding = model.bindList('/Products', { pageSize: 1 })

    expect(binding.suspend()).toBe(binding)
    expect(binding.isSuspended()).toBe(true)
    expect(() => binding.suspend()).toThrow('already suspended')
    await expect(binding.requestContexts(0, 1)).rejects.toThrow('suspended')
    await expect(binding.refresh()).resolves.toEqual([])
    expect(requests).toHaveLength(0)
    await binding.sort([{ path: 'Name' }])
    expect(requests).toHaveLength(0)

    expect(binding.resume()).toBe(binding)
    expect(binding.isSuspended()).toBe(false)
    await vi.waitFor(() => expect(requests).toHaveLength(1))
    expect(requests[0]?.searchParams.get('$orderby')).toBe('Name asc')
    await vi.waitFor(() => expect(binding.contexts.value[0]?.object.value).toEqual({ ID: 1 }))
    expect(() => binding.resume()).toThrow('not suspended')
    binding.create({ ID: 2 }, { groupId: 'manual' })
    expect(() => binding.suspend()).toThrow('while changes are pending')
    expect(binding.isSuspended()).toBe(false)
    binding.destroy()
  })

  it('keeps an out-of-range empty OData V4 read from finalizing the collection length', async () => {
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async (input: RequestInfo | URL) => {
        const url = new URL(input.toString())
        return jsonResponse({
          value: url.searchParams.get('$skip') === '10' ? [] : [{ ID: 1 }, { ID: 2 }],
        })
      },
    })
    const binding = model.bindList('/Products', { pageSize: 2 })

    await binding.requestContexts(10, 2)
    expect(binding.length.value).toBeUndefined()
    expect(binding.getLength()).toBe(0)
    expect(binding.isLengthFinal()).toBe(false)

    await binding.requestContexts(0, 2)
    expect(binding.length.value).toBeUndefined()
    expect(binding.getLength()).toBe(12)
    expect(binding.isLengthFinal()).toBe(false)
    binding.destroy()
  })

  it('coalesces concurrent OData list requests that overlap a pending range', async () => {
    const requests: URL[] = []
    let resolveInitial!: (response: Response) => void
    const initialResponse = new Promise<Response>((resolve) => {
      resolveInitial = resolve
    })
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async (input: RequestInfo | URL) => {
        const url = new URL(input.toString())
        requests.push(url)
        if (url.searchParams.get('$skip') === '0')
          return initialResponse
        const start = Number(url.searchParams.get('$skip') ?? 0)
        const length = Number(url.searchParams.get('$top') ?? 0)
        return jsonResponse({
          'value': Array.from({ length }, (_, offset) => ({ ID: start + offset })),
          '@odata.count': 10,
        })
      },
    })
    const binding = model.bindList('/Products', { pageSize: 2 })

    const firstRequest = binding.requestContexts(0, 4)
    await vi.waitFor(() => expect(requests).toHaveLength(1))
    const overlappingRequest = binding.requestContexts(2, 4)
    await Promise.resolve()
    expect(requests).toHaveLength(1)

    resolveInitial(jsonResponse({
      'value': Array.from({ length: 4 }, (_, ID) => ({ ID })),
      '@odata.count': 10,
    }))
    await Promise.all([firstRequest, overlappingRequest])

    expect(requests.map(url => [url.searchParams.get('$skip'), url.searchParams.get('$top')])).toEqual([
      ['0', '4'],
      ['4', '2'],
    ])
    expect((await binding.requestContexts(1, 4)).map(context => context.getProperty('ID'))).toEqual([1, 2, 3, 4])
    expect(requests).toHaveLength(2)
    binding.destroy()
  })

  it('includes locally created contexts in an unknown OData V4 length estimate', async () => {
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      csrfToken: 'v4-length-create-token',
      fetch: async () => jsonResponse({ '@odata.id': 'Products(9)', 'ID': 9, 'Name': 'Created' }, 201),
    })
    const binding = model.bindList('/Products', { pageSize: 2 })
    const created = binding.create({ Name: 'Created' }, { groupId: '$direct' })

    await created.created()

    expect(binding.getLength()).toBe(11)
    expect(binding.isLengthFinal()).toBe(false)
  })

  it('sorts and filters by changing server query options and reloads from the first page', async () => {
    const urls: URL[] = []
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async (input: RequestInfo | URL) => {
        const url = new URL(input.toString())
        urls.push(url)
        if (url.searchParams.has('$filter'))
          return jsonResponse({ 'value': [{ ID: 4, Name: 'Filtered' }], '@odata.count': 1 })
        if (url.searchParams.has('$orderby'))
          return jsonResponse({ 'value': [{ ID: 3, Name: 'Sorted' }], '@odata.count': 1 })
        return jsonResponse({ 'value': [{ ID: 1, Name: 'Initial' }], '@odata.count': 4 })
      },
    })
    const list = useODataList(model, 'Products', { pageSize: 1 })
    await list.ready

    await list.sort([{ path: 'Name', descending: true }, { path: 'ID' }])
    expect(list.rows.value).toEqual([{ ID: 3, Name: 'Sorted' }])
    expect(urls.at(-1)?.searchParams.get('$orderby')).toBe('Name desc,ID asc')

    await list.filter('contains(Name,\'Filtered\')')
    expect(list.rows.value).toEqual([{ ID: 4, Name: 'Filtered' }])
    expect(urls.at(-1)?.searchParams.get('$filter')).toBe('contains(Name,\'Filtered\')')

    await list.sort()
    expect(urls.at(-1)?.searchParams.has('$orderby')).toBe(false)
    expect(urls.at(-1)?.searchParams.get('$filter')).toBe('contains(Name,\'Filtered\')')
    await list.filter()
    expect(urls.at(-1)?.searchParams.has('$filter')).toBe(false)
  })

  it.each([
    {
      label: 'OData V2',
      makeModel: (fetcher: typeof fetch) => createODataV2Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher }),
      contains: `substringof('O''Neil',Name)`,
    },
    {
      label: 'OData V4',
      makeModel: (fetcher: typeof fetch) => createODataV4Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher }),
      contains: `contains(Name,'O''Neil')`,
    },
  ])('maps SAP application, bound, and control filters to server query groups for $label', async ({ makeModel, contains, label }) => {
    const urls: URL[] = []
    const list = useODataList(makeModel(async (input: RequestInfo | URL) => {
      urls.push(new URL(input.toString()))
      return jsonResponse({ value: [], d: { results: [], __count: '0' } })
    }), 'Products', { pageSize: 2, $filter: `Category eq 'Hardware'` })
    await list.ready

    await list.binding.filter([{ path: 'Name', operator: 'Contains', value1: `O'Neil` }], 'Control')
    expect(urls.at(-1)?.searchParams.get('$filter')).toBe(`(Category eq 'Hardware') and (${contains})`)

    await list.binding.filter([{ path: 'Status', operator: 'EQ', value1: 'Available' }], 'Application')
    expect(urls.at(-1)?.searchParams.get('$filter')).toBe(`(Category eq 'Hardware') and (Status eq 'Available') and (${contains})`)

    await list.filter([{ path: 'Status', operator: 'NE', value1: 'Blocked' }], 'ApplicationBound')
    expect(urls.at(-1)?.searchParams.get('$filter')).toBe(`(Category eq 'Hardware') and ((Status eq 'Available' or Status ne 'Blocked')) and (${contains})`)

    await list.filter([], 'ApplicationBound')
    expect(urls.at(-1)?.searchParams.get('$filter')).toBe(`(Category eq 'Hardware') and (Status eq 'Available') and (${contains})`)

    await list.binding.filter([], 'Application')
    expect(urls.at(-1)?.searchParams.get('$filter')).toBe(`(Category eq 'Hardware') and (${contains})`)

    await list.binding.filter([], 'Control')
    expect(urls.at(-1)?.searchParams.get('$filter')).toBe(`(Category eq 'Hardware')`)

    await list.filter([{ path: 'Name', operator: 'EQ', value1: 'control' }], 'Control')
    await list.filter([{ path: 'Status', operator: 'EQ', value1: 'default' }])
    expect(urls.at(-1)?.searchParams.get('$filter')).toBe(label === 'OData V2'
      ? `(Category eq 'Hardware') and (Status eq 'default')`
      : `(Category eq 'Hardware') and (Status eq 'default') and (Name eq 'control')`)
    list.binding.destroy()
  })

  it.each([
    {
      label: 'OData V2',
      isV2: true,
      createModel: (fetcher: typeof fetch) => createODataV2Model({ serviceUrl: 'https://example.test/odata', defaultCountMode: 'None', fetch: fetcher }),
      expectedFilter: `(Category eq 'Hardware') and (substringof('Phone',Name))`,
    },
    {
      label: 'OData V4',
      isV2: false,
      createModel: (fetcher: typeof fetch) => createODataV4Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher }),
      expectedFilter: `(Category eq 'Hardware') and (contains(Name,'Phone'))`,
    },
  ])('applies a complete table query in one server refresh for $label', async ({ createModel, expectedFilter, isV2 }) => {
    const urls: URL[] = []
    const model = createModel(async (input: RequestInfo | URL) => {
      const url = new URL(input.toString())
      urls.push(url)
      const result = [{ ID: 4, Name: 'Phone' }]
      return url.pathname.endsWith('/$metadata')
        ? new Response('<edmx:Edmx xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx" />', { headers: { 'content-type': 'application/xml' } })
        : url.pathname.endsWith('/Products')
          ? jsonResponse(url.searchParams.has('$filter')
              ? isV2 ? { d: { results: result, __count: '1' } } : { 'value': result, '@odata.count': 1 }
              : isV2 ? { d: { results: [], __count: '4' } } : { 'value': [], '@odata.count': 4 })
          : jsonResponse({})
    })
    const list = useODataList(model, 'Products', { pageSize: 2, $filter: `Category eq 'Hardware'` })
    await list.ready
    const requestCountBeforeQuery = urls.length

    await list.binding.applyQuery(
      [{ path: 'Name', descending: true }, { path: 'Price' }],
      [{ path: 'Name', operator: 'Contains', value1: 'Phone' }],
    )

    const query = urls.at(-1)!
    expect(urls).toHaveLength(requestCountBeforeQuery + 1)
    expect(query.searchParams.get('$orderby')).toBe('Name desc,Price asc')
    expect(query.searchParams.get('$filter')).toBe(expectedFilter)
    expect(list.rows.value).toEqual([{ ID: 4, Name: 'Phone' }])
    list.binding.destroy()
  })

  it('ignores a pre-sort response when the server query changes during an in-flight request', async () => {
    let resolveInitial!: (response: Response) => void
    let initialSignal: AbortSignal | undefined
    const initialResponse = new Promise<Response>((resolve) => {
      resolveInitial = resolve
    })
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      fetch: (input, init) => {
        const url = new URL(input.toString())
        if (url.searchParams.has('$orderby'))
          return Promise.resolve(jsonResponse({ 'value': [{ ID: 2, Name: 'Sorted' }], '@odata.count': 1 }))
        initialSignal = init?.signal as AbortSignal | undefined
        return initialResponse
      },
    })
    const list = useODataList(model, 'Products', { pageSize: 1 })
    const initialReady = list.ready

    await list.sort([{ path: 'Name' }])
    expect(list.rows.value).toEqual([{ ID: 2, Name: 'Sorted' }])
    expect(initialSignal?.aborted).toBe(true)

    resolveInitial(jsonResponse({ 'value': [{ ID: 1, Name: 'Stale' }], '@odata.count': 1 }))
    await initialReady
    expect(list.rows.value).toEqual([{ ID: 2, Name: 'Sorted' }])
    list.binding.destroy()
  })

  it('preserves transient list rows and rejects server query changes while they are pending', async () => {
    const requests: URL[] = []
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async (input: RequestInfo | URL) => {
        requests.push(new URL(input.toString()))
        return jsonResponse({ value: [{ ID: 1, Name: 'Server' }] })
      },
    })
    const list = useODataList(model, 'Products')
    await list.ready
    const transient = list.binding.create({ ID: 2, Name: 'Local' }, { groupId: 'manual' })

    await expect(list.sort([{ path: 'Name', descending: true }])).rejects.toThrow('Cannot change OData list parameters while transient entities are pending.')
    await expect(list.filter('Name eq \'Local\'')).rejects.toThrow('Cannot change OData list parameters while transient entities are pending.')
    const requestCountBeforeCombinedQuery = requests.length
    expect(() => list.binding.applyQuery(
      [{ path: 'Name', descending: true }],
      [{ path: 'Name', operator: 'Contains', value1: 'Local' }],
    )).toThrow('Cannot change OData list parameters while transient entities are pending.')
    expect(requests).toHaveLength(requestCountBeforeCombinedQuery)
    expect(list.binding.parameters.$orderby).toBeUndefined()
    expect(list.binding.parameters.$filter).toBeUndefined()
    expect(list.rows.value).toEqual([{ ID: 2, Name: 'Local' }, { ID: 1, Name: 'Server' }])
    expect(transient.isTransient()).toBe(true)

    list.binding.destroy()
  })

  it('publishes and replaces V2 header messages through a reactive path-filtered message stream', async () => {
    let includeMessage = true
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async () => new Response(JSON.stringify({ d: { ID: 1, Name: 'A' } }), {
        headers: includeMessage
          ? { 'content-type': 'application/json', 'sap-message': JSON.stringify({
              code: 'WARN',
              message: 'Product has a warning',
              severity: 'warning',
              target: 'Products(1)/Name',
              details: [{ code: 'INFO', message: { value: 'Additional detail' }, severity: 'info', target: 'Products(1)/Price' }],
            }) }
          : { 'content-type': 'application/json' },
      }),
    })
    const target = shallowRef('Products(1)')
    const messages = useODataMessages(model, target)

    await model.read('Products(1)')
    expect(model.messages.value.map(message => [message.code, message.severity])).toEqual([
      ['WARN', 'Warning'],
      ['INFO', 'Information'],
    ])
    expect(messages.value).toHaveLength(2)
    target.value = 'Products(2)'
    expect(messages.value).toHaveLength(0)

    includeMessage = false
    await model.read('Products(1)')
    expect(model.messages.value).toHaveLength(0)
  })

  it('exposes response messages on the matching reactive OData list binding', async () => {
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      useBatch: false,
      fetch: async (input) => {
        const url = new URL(input.toString())
        const headers = new Headers({ 'content-type': 'application/json' })
        if (!url.pathname.endsWith('/$count')) {
          headers.set('sap-message', JSON.stringify({
            code: 'NAME_REVIEW',
            message: 'Name needs review',
            severity: 'warning',
            target: 'Products(1)/Name',
          }))
        }
        return new Response(JSON.stringify({ d: { results: [{ ID: 1, Name: 'A' }] } }), { headers })
      },
    })
    const binding = model.bindList('/Products')

    try {
      await binding.requestContexts(0, 1)
      expect(binding.messages.value.map(message => [message.code, message.message, message.severity])).toEqual([
        ['NAME_REVIEW', 'Name needs review', 'Warning'],
      ])
    }
    finally {
      binding.destroy()
    }
  })

  it('builds and clears a V2 message filter while restoring application filters', async () => {
    const requestedFilters: Array<string | null> = []
    const metadata = `<?xml version="1.0"?><edmx:Edmx xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx" xmlns:edm="http://schemas.microsoft.com/ado/2008/09/edm" Version="1.0"><edmx:DataServices><edm:Schema Namespace="Example"><edm:EntityType Name="Product"><edm:Key><edm:PropertyRef Name="ID" /></edm:Key><edm:Property Name="ID" Type="Edm.Int32" /><edm:Property Name="Name" Type="Edm.String" /></edm:EntityType><edm:EntityContainer Name="Container"><edm:EntitySet Name="Products" EntityType="Example.Product" /></edm:EntityContainer></edm:Schema></edmx:DataServices></edmx:Edmx>`
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      useBatch: false,
      fetch: async (input) => {
        const url = new URL(input.toString())
        if (url.pathname.endsWith('/$metadata'))
          return new Response(metadata, { headers: { 'content-type': 'application/xml' } })
        if (!url.pathname.endsWith('/$count'))
          requestedFilters.push(url.searchParams.get('$filter'))
        return new Response(JSON.stringify({ d: { results: [{ ID: 1, Name: 'A' }] } }), {
          headers: {
            'content-type': 'application/json',
            'sap-message': JSON.stringify({
              code: 'NAME_REQUIRED',
              message: 'Name is required',
              severity: 'error',
              target: 'Products(ID=1)/Name',
              details: [{ code: 'PRICE_REQUIRED', message: 'Price is required', severity: 'error', target: 'Products(ID=2)/Price' }],
            }),
          },
        })
      },
    })
    const binding = model.bindList('/Products')
    await binding.filter({ path: 'Name', operator: 'EQ', value1: 'remember me' }, 'Application')
    await binding.requestContexts(0, 1)
    expect(binding.messageFilterAvailable.value).toBe(true)
    const filter = await binding.requestFilterForMessages(message => message.severity === 'Error')

    expect(filter).toEqual({
      filters: [
        { path: 'ID', operator: 'EQ', value1: 1 },
        { path: 'ID', operator: 'EQ', value1: 2 },
      ],
      and: false,
    })
    await binding.applyMessageFilter(filter!)
    expect(requestedFilters.at(-1)).toContain('ID eq 1 or ID eq 2')
    await binding.filter({ path: 'Name', operator: 'EQ', value1: 'updated while filtered' }, 'Application')
    expect(requestedFilters.at(-1)).toContain('ID eq 1 or ID eq 2')
    await binding.clearMessageFilter()
    expect(requestedFilters.at(-1)).toContain('Name eq \'updated while filtered\'')
    binding.destroy()
  })

  it('resolves unnamed V2 key predicates through service metadata', async () => {
    const metadata = `<?xml version="1.0"?><edmx:Edmx xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx" xmlns:edm="http://schemas.microsoft.com/ado/2008/09/edm" Version="1.0"><edmx:DataServices><edm:Schema Namespace="Example"><edm:EntityType Name="Product"><edm:Key><edm:PropertyRef Name="ID" /></edm:Key><edm:Property Name="ID" Type="Edm.Int32" /></edm:EntityType><edm:EntityContainer Name="Container"><edm:EntitySet Name="Products" EntityType="Example.Product" /></edm:EntityContainer></edm:Schema></edmx:DataServices></edmx:Edmx>`
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      useBatch: false,
      fetch: async (input) => {
        const url = new URL(input.toString())
        if (url.pathname.endsWith('/$metadata'))
          return new Response(metadata, { headers: { 'content-type': 'application/xml' } })
        return new Response(JSON.stringify({ d: { results: [{ ID: 7, Name: 'A' }] } }), {
          headers: {
            'content-type': 'application/json',
            'sap-message': JSON.stringify({ code: 'INVALID', message: 'Invalid row', severity: 'error', target: 'Products(7)/Name' }),
          },
        })
      },
    })
    const binding = model.bindList('/Products', { countMode: ODataV2CountModes.None })
    await binding.requestContexts(0, 1)
    await expect(binding.requestFilterForMessages()).resolves.toEqual({ path: 'ID', operator: 'EQ', value1: 7 })
    binding.destroy()
  })

  it('builds V4 message filters from composite predicates without splitting quoted commas', async () => {
    const requestedFilters: Array<string | null> = []
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async (input) => {
        const url = new URL(input.toString())
        if (url.pathname.endsWith('/$metadata'))
          return new Response(v4KeyPredicateMetadata, { headers: { 'content-type': 'application/xml' } })
        requestedFilters.push(url.searchParams.get('$filter'))
        return new Response(JSON.stringify({ 'value': [{ ID: 7, Details: { Code: 'A,B' }, Name: 'A' }], '@odata.count': 1 }), {
          headers: {
            'content-type': 'application/json',
            'sap-messages': JSON.stringify([{ code: 'NAME_REQUIRED', message: 'Name is required', numericSeverity: 4, target: '/Products(TenantKey=\'A%2CB\',ID=7)/Name' }]),
          },
        })
      },
    })
    const binding = model.bindList('/Products', { $count: true })
    await binding.requestContexts(0, 1)
    expect(binding.messageFilterAvailable.value).toBe(true)
    const filter = await binding.requestFilterForMessages()

    expect(filter).toEqual({
      filters: [
        { path: 'Details/Code', operator: 'EQ', value1: 'A,B' },
        { path: 'ID', operator: 'EQ', value1: 7 },
      ],
      and: true,
    })
    await binding.applyMessageFilter(filter!)
    expect(requestedFilters.at(-1)).toContain('Details/Code eq \'A,B\' and ID eq 7')
    await binding.clearMessageFilter()
    expect(requestedFilters.at(-1)).toBeNull()
    binding.destroy()
  })

  it('resolves unnamed V4 key predicates through CSDL metadata', async () => {
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async (input) => {
        const url = new URL(input.toString())
        if (url.pathname.endsWith('/$metadata'))
          return new Response(v4MetaModelMetadata, { headers: { 'content-type': 'application/xml' } })
        return new Response(JSON.stringify({ 'value': [{ ID: 7, Name: 'A' }], '@odata.count': 1 }), {
          headers: {
            'content-type': 'application/json',
            'sap-messages': JSON.stringify([{ code: 'INVALID', message: 'Invalid row', numericSeverity: 4, target: 'Products(7)/Name' }]),
          },
        })
      },
    })
    const binding = model.bindList('/Products', { $count: true })
    await binding.requestContexts(0, 1)
    expect(binding.messageFilterAvailable.value).toBe(true)
    await expect(binding.requestFilterForMessages()).resolves.toEqual({ path: 'ID', operator: 'EQ', value1: 7 })
    binding.destroy()
  })

  it('exposes V4 request errors on their reactive OData list binding', async () => {
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async () => new Response(JSON.stringify({
        error: {
          code: 'INVALID_PRODUCT',
          message: 'The product is invalid',
          details: [{ code: 'NAME_REQUIRED', message: 'Name is required', target: 'Name', numericSeverity: 4 }],
        },
      }), { status: 400, headers: { 'content-type': 'application/json' } }),
    })
    const binding = model.bindList('/Products')

    try {
      await expect(binding.requestContexts(0, 1)).rejects.toThrow('The product is invalid')
      expect(binding.messages.value.map(message => [message.code, message.message, message.severity])).toEqual([
        ['INVALID_PRODUCT', 'The product is invalid', 'Error'],
        ['NAME_REQUIRED', 'Name is required', 'Error'],
      ])
      expect(binding.messageFilterAvailable.value).toBe(false)
    }
    finally {
      binding.destroy()
    }
  })

  it('matches SAP OData getMessages(context) for that entity and child properties', async () => {
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async () => new Response(JSON.stringify({ d: { ID: 1, Name: 'Monitor' } }), {
        headers: { 'content-type': 'application/json', 'sap-message': JSON.stringify({
          code: 'MATCH',
          message: 'Name needs review',
          severity: 'warning',
          target: 'Products(1)/Name',
          details: [{ code: 'OTHER', message: 'Another product', severity: 'error', target: '/Products(10)/Name' }],
        }) },
      }),
    })
    const context = new ODataContext('/Products(1)', { ID: 1, Name: 'Monitor' })
    const messages = useODataMessages(model, context)
    await model.read('Products(1)')

    expect(model.getMessages(context).map(message => message.code)).toEqual(['MATCH'])
    expect(messages.value.map(message => message.code)).toEqual(['MATCH'])
    context.setPath('/Products(10)')
    expect(model.getMessages(context).map(message => message.code)).toEqual(['OTHER'])
    expect(messages.value.map(message => message.code)).toEqual(['OTHER'])
  })

  it('publishes V4 field messages from an error body while rejecting the request', async () => {
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      csrfToken: 'test-token',
      fetch: async () => new Response(JSON.stringify({
        error: {
          code: 'VALIDATION',
          message: 'The product is invalid',
          details: [{ code: 'NAME_REQUIRED', message: 'Name is required', target: 'Name', numericSeverity: 3 }],
        },
      }), { status: 400, headers: { 'content-type': 'application/json' } }),
    })

    await expect(model.executeAction('Products(1)/Validate')).rejects.toThrow('The product is invalid')
    expect(model.messages.value.map(message => [message.message, message.severity, message.technical])).toEqual([
      ['The product is invalid', 'Error', true],
      ['Name is required', 'Warning', true],
    ])
    expect(model.getMessages('Name')).toHaveLength(1)
    model.clearMessages('Name')
    expect(model.messages.value).toHaveLength(1)
  })

  it('maps relative OData field messages to property binding value state', async () => {
    let requestPath = ''
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      csrfToken: 'test-token',
      updateGroupId: '$direct',
      fetch: async (input) => {
        const url = new URL(input.toString())
        if (url.pathname.endsWith('/$metadata'))
          return new Response(v4MetaModelMetadata, { headers: { 'content-type': 'application/xml' } })
        requestPath = url.pathname
        return new Response(null, {
          status: 204,
          headers: {
            'sap-messages': JSON.stringify([
              { code: 'NAME_WARNING', message: 'Check the name', target: 'Name', numericSeverity: 3 },
              { code: 'NAME_ERROR', message: 'Name is already used', target: 'Name', numericSeverity: 4 },
              { code: 'PRICE_INFO', message: 'Price is unchanged', target: 'Price', numericSeverity: 2 },
            ]),
          },
        })
      },
    })
    const context = new ODataContext('/Products(1)', { ID: 1, Name: 'Keyboard', Price: 20 })
    const binding = model.bindProperty<string>('Name', context)
    await binding.typeReady
    const changeHandler = vi.fn()
    binding.attachChange(changeHandler)

    await binding.setValue('Mouse')

    expect(requestPath).toBe('/odata/Products(1)')
    expect(binding.getMessages().map(message => [message.code, message.severity])).toEqual([
      ['NAME_ERROR', 'Error'],
      ['NAME_WARNING', 'Warning'],
    ])
    expect(binding.getValueState()).toBe('Error')
    expect(binding.getValueStateText()).toBe('Name is already used')
    expect(binding.valueState.value).toBe('Error')
    expect(changeHandler).toHaveBeenCalledTimes(2)

    context.setPath('/Products(1)/draft')
    expect(binding.getMessages()).toHaveLength(0)
    expect(binding.getValueState()).toBe('None')
    expect(binding.getValueStateText()).toBe('')

    model.clearMessages('/Products(1)/Name')
    expect(model.messages.value.map(message => message.code)).toEqual(['PRICE_INFO'])
    expect(changeHandler).toHaveBeenCalledTimes(4)
    binding.detachChange(changeHandler)
    binding.destroy()
  })

  it('follows OData V4 server-driven next links without adding skip/top options', async () => {
    const requestUrls: URL[] = []
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(input.toString())
      requestUrls.push(url)
      return requestUrls.length === 1
        ? jsonResponse({ 'value': [{ ID: 1, Name: 'A' }], '@odata.nextLink': 'Products?$select=ID,Name&$skiptoken=next%2Bpage' })
        : jsonResponse({ value: [{ ID: 2, Name: 'B' }] })
    })
    const model = createODataV4Model({ serviceUrl: 'https://example.test/odata?sap-client=100', fetch: fetcher })
    const list = useODataList(model, '/Products', { pageSize: 1, $select: ['ID', 'Name'] })
    await list.ready

    expect(list.hasMore.value).toBe(true)
    await list.loadMore()

    expect(requestUrls).toHaveLength(2)
    expect(requestUrls[1]?.pathname).toBe('/odata/Products')
    expect(requestUrls[1]?.searchParams.get('$skiptoken')).toBe('next+page')
    expect(requestUrls[1]?.searchParams.get('$select')).toBe('ID,Name')
    expect(requestUrls[1]?.searchParams.get('$skip')).toBeNull()
    expect(requestUrls[1]?.searchParams.get('$top')).toBeNull()
    expect(requestUrls[1]?.searchParams.get('sap-client')).toBe('100')
    expect(list.rows.value.map(row => row.ID)).toEqual([1, 2])
    expect(list.hasMore.value).toBe(false)
  })

  it('follows OData V2 d.__next continuation links', async () => {
    const requestUrls: URL[] = []
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(input.toString())
      requestUrls.push(url)
      return requestUrls.length === 1
        ? jsonResponse({ d: { results: [{ ID: '1' }], __count: '2', __next: 'https://example.test/odata/Products?$skiptoken=legacy-next' } })
        : jsonResponse({ d: { results: [{ ID: '2' }], __count: '2' } })
    })
    const model = createODataV2Model({ serviceUrl: 'https://example.test/odata?sap-client=200', fetch: fetcher })
    const list = useODataList(model, '/Products', { pageSize: 1, countMode: 'None' })
    await list.ready
    await list.loadMore()

    expect(requestUrls).toHaveLength(2)
    expect(requestUrls[1]?.searchParams.get('$skiptoken')).toBe('legacy-next')
    expect(requestUrls[1]?.searchParams.get('$skip')).toBeNull()
    expect(requestUrls[1]?.searchParams.get('$inlinecount')).toBeNull()
    expect(requestUrls[1]?.searchParams.get('sap-client')).toBe('200')
    expect(list.rows.value.map(row => row.ID)).toEqual(['1', '2'])
    expect(list.hasMore.value).toBe(false)
  })

  it('discovers RAP draft actions from CSDL and executes the V4 lifecycle operations', async () => {
    const requests: Array<{ url: URL, init: RequestInit }> = []
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const url = new URL(input.toString())
        requests.push({ url, init })
        if (url.pathname.endsWith('/$metadata'))
          return new Response(draftMetadata, { headers: { 'content-type': 'application/xml', 'x-csrf-token': 'draft-token' } })
        if (url.pathname.endsWith('/com.example.Discard'))
          return new Response(null, { status: 204 })
        return jsonResponse({ ID: 7, IsActiveEntity: url.pathname.includes('Activate') })
      },
    })

    expect(await model.getDraftActions('Products')).toEqual({
      newAction: 'Products/com.example.CreateProduct',
      edit: 'com.example.Edit',
      activate: 'com.example.Activate',
      discard: 'com.example.Discard',
      prepare: 'com.example.Prepare',
    })
    await model.editDraft('Products(ID=7)', 'Products')
    await model.activateDraft('Products(ID=7,IsActiveEntity=false)', 'Products')
    await model.discardDraft('Products(ID=7)', 'Products')
    await model.prepareDraft('Products(ID=7)', 'Products')

    const actionRequests = requests.filter(request => !request.url.pathname.endsWith('/$metadata'))
    expect(actionRequests.map(request => request.url.pathname)).toEqual([
      '/odata/Products(ID=7,IsActiveEntity=true)/com.example.Edit',
      '/odata/Products(ID=7,IsActiveEntity=false)/com.example.Activate',
      '/odata/Products(ID=7,IsActiveEntity=false)/com.example.Discard',
      '/odata/Products(ID=7,IsActiveEntity=false)/com.example.Prepare',
    ])
    expect(JSON.parse(String(actionRequests[0]?.init.body))).toEqual({ PreserveChanges: true })
    expect(JSON.parse(String(actionRequests[1]?.init.body))).toEqual({ SideEffectsQualifier: '' })
    expect(JSON.parse(String(actionRequests[2]?.init.body))).toEqual({})
    expect(JSON.parse(String(actionRequests[3]?.init.body))).toEqual({ SideEffectsQualifier: '' })
    expect(actionRequests.every(request => new Headers(request.init.headers).get('x-csrf-token') === 'draft-token')).toBe(true)
    expect(requests.filter(request => request.url.pathname.endsWith('/$metadata'))).toHaveLength(1)
  })

  it('discovers V2 draft FunctionImports, encodes context parameters, and uses DELETE when DiscardAction is absent', async () => {
    const requests: Array<{ url: URL, init: RequestInit }> = []
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      csrfToken: 'test-token',
      fetch: async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const url = new URL(input.toString())
        requests.push({ url, init })
        if (url.pathname.endsWith('/$metadata'))
          return new Response(v2DraftMetadata, { headers: { 'content-type': 'application/xml' } })
        if (init.method === 'GET')
          return jsonResponse({ d: { ActiveOrderID: 'Order O\'Brien', OrderDraftUUID: '00000000-0000-0000-0000-000000000001', IsActiveEntity: true } })
        if (url.pathname.endsWith('/OrderEdit'))
          return jsonResponse({ d: { ActiveOrderID: 'Order O\'Brien', OrderDraftUUID: '00000000-0000-0000-0000-000000000001', IsActiveEntity: false } })
        if (url.pathname.endsWith('/OrderPreparation'))
          return jsonResponse({ d: { ActiveOrderID: 'Order O\'Brien', OrderDraftUUID: '00000000-0000-0000-0000-000000000001', IsActiveEntity: false } })
        if (url.pathname.endsWith('/OrderActivation'))
          return jsonResponse({ d: { ActiveOrderID: 'Order O\'Brien', OrderDraftUUID: '00000000-0000-0000-0000-000000000001', IsActiveEntity: true } })
        if (init.method === 'DELETE')
          return new Response(null, { status: 204 })
        throw new Error(`Unexpected OData request: ${url}`)
      },
    })

    expect(await model.getDraftActions('Orders')).toEqual({
      edit: 'OrderEdit',
      activate: 'OrderActivation',
      prepare: 'OrderPreparation',
      newAction: 'OrderNew',
    })
    await model.editDraft('Orders(ActiveOrderID=\'Order O\'\'Brien\',OrderDraftUUID=guid\'00000000-0000-0000-0000-000000000001\')', 'Orders')
    await model.prepareDraft('Orders(ActiveOrderID=\'Order O\'\'Brien\',OrderDraftUUID=guid\'00000000-0000-0000-0000-000000000001\')', 'Orders')
    await model.activateDraft('Orders(ActiveOrderID=\'Order O\'\'Brien\',OrderDraftUUID=guid\'00000000-0000-0000-0000-000000000001\')', 'Orders')
    await model.discardDraft('Orders(ActiveOrderID=\'Order O\'\'Brien\',OrderDraftUUID=guid\'00000000-0000-0000-0000-000000000001\')', 'Orders')

    const edit = requests.find(request => request.url.pathname.endsWith('/OrderEdit'))!
    expect(edit.init.method).toBe('POST')
    expect(edit.url.searchParams.get('ActiveOrderID')).toBe('\'Order O\'\'Brien\'')
    expect(edit.url.searchParams.get('OrderDraftUUID')).toBe('guid\'00000000-0000-0000-0000-000000000001\'')
    expect(requests.find(request => request.url.pathname.endsWith('/OrderPreparation'))?.url.searchParams.get('SideEffectsQualifier')).toBe('\'\'')
    expect(requests.find(request => request.url.pathname.endsWith('/OrderActivation'))?.url.searchParams.get('SideEffectsQualifier')).toBe('\'\'')
    expect(requests.some(request => request.init.method === 'DELETE' && request.url.pathname.startsWith('/odata/Orders('))).toBe(true)
  })

  it('creates V2 RAP drafts using the standard entity-set POST and returns a persisted context', async () => {
    const requests: Array<{ url: URL, init: RequestInit }> = []
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      csrfToken: 'test-token',
      fetch: async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const url = new URL(input.toString())
        requests.push({ url, init })
        if (url.pathname.endsWith('/$metadata'))
          return new Response(v2DraftMetadata, { headers: { 'content-type': 'application/xml' } })
        if (url.pathname.endsWith('/Orders') && init.method === 'POST')
          return jsonResponse({ d: { ActiveOrderID: 'NEW', OrderDraftUUID: '00000000-0000-0000-0000-000000000002', IsActiveEntity: false } })
        throw new Error(`Unexpected OData request: ${url}`)
      },
    })

    const context = await model.createDraft('Orders', { ActiveOrderID: 'NEW' })
    expect(context.isTransient()).not.toBe(true)
    expect(context.getProperty('IsActiveEntity')).toBe(false)
    expect(context.getPath()).toContain('NEW')
    const create = requests.find(request => request.url.pathname.endsWith('/Orders'))!
    expect(create.init.method).toBe('POST')
    expect(JSON.parse(String(create.init.body))).toEqual({ ActiveOrderID: 'NEW' })
  })

  it('uses a V2 DraftRoot NewAction only when explicitly requested and creates a keyed draft context', async () => {
    const requests: Array<{ url: URL, init: RequestInit }> = []
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      csrfToken: 'test-token',
      fetch: async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const url = new URL(input.toString())
        requests.push({ url, init })
        if (url.pathname.endsWith('/$metadata'))
          return new Response(v2DraftMetadata, { headers: { 'content-type': 'application/xml' } })
        if (url.pathname.endsWith('/OrderNew'))
          return jsonResponse({ d: { ActiveOrderID: 'NEW', OrderDraftUUID: '00000000-0000-0000-0000-000000000004', IsActiveEntity: false } })
        throw new Error(`Unexpected OData request: ${url}`)
      },
    })

    expect((await model.getDraftActions('Orders'))?.newAction).toBe('OrderNew')
    const context = await model.createDraftWithNewAction('Orders', { ActiveOrderID: 'NEW' })
    expect(context.isTransient()).not.toBe(true)
    expect(context.getProperty('IsActiveEntity')).toBe(false)
    expect(context.getPath()).toContain('OrderDraftUUID=guid')
    const request = requests.find(entry => entry.url.pathname.endsWith('/OrderNew'))!
    expect(request.init.method).toBe('POST')
    expect(request.url.searchParams.get('ActiveOrderID')).toBe('\'NEW\'')
    expect(requests.some(entry => entry.url.pathname.endsWith('/Orders'))).toBe(false)
  })

  it('runs the V2 draft lifecycle through Vue session state without adding V4-only path keys', async () => {
    const requests: Array<{ url: URL, init: RequestInit }> = []
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      csrfToken: 'test-token',
      fetch: async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const url = new URL(input.toString())
        requests.push({ url, init })
        if (url.pathname.endsWith('/$metadata'))
          return new Response(v2DraftMetadata, { headers: { 'content-type': 'application/xml' } })
        if (init.method === 'GET')
          return jsonResponse({ d: { ActiveOrderID: 'SO-1', OrderDraftUUID: '00000000-0000-0000-0000-000000000003', IsActiveEntity: true } })
        if (url.pathname.endsWith('/OrderEdit'))
          return jsonResponse({ d: { ActiveOrderID: 'SO-1', OrderDraftUUID: '00000000-0000-0000-0000-000000000003', IsActiveEntity: false } })
        if (url.pathname.endsWith('/OrderActivation'))
          return jsonResponse({ d: { ActiveOrderID: 'SO-1', OrderDraftUUID: '00000000-0000-0000-0000-000000000003', IsActiveEntity: true } })
        throw new Error(`Unexpected OData request: ${url}`)
      },
    })
    const context = new ODataContext('Orders(ActiveOrderID=\'SO-1\',OrderDraftUUID=guid\'00000000-0000-0000-0000-000000000003\')', {
      ActiveOrderID: 'SO-1',
      OrderDraftUUID: '00000000-0000-0000-0000-000000000003',
      IsActiveEntity: true,
    })
    const session = useODataV2DraftSession(model, context, 'Orders')

    expect(session.state.value).toBe('active')
    expect(await session.edit()).toBe('editing')
    expect(session.state.value).toBe('editing')
    expect(context.getProperty('IsActiveEntity')).toBe(false)
    expect(context.getPath()).not.toContain('IsActiveEntity=')
    expect(await session.activate()).toBe('active')
    expect(context.getProperty('IsActiveEntity')).toBe(true)
    expect(context.getPath()).not.toContain('IsActiveEntity=')
    expect(requests.filter(request => request.url.pathname.endsWith('/OrderEdit') || request.url.pathname.endsWith('/OrderActivation'))).toHaveLength(2)
  })

  it('saves V2 draft property bindings before activating the draft', async () => {
    const operationOrder: string[] = []
    const requests: Array<{ url: URL, init: RequestInit }> = []
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      csrfToken: 'v2-draft-save-token',
      updateGroupId: '$direct',
      fetch: async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const url = new URL(input.toString())
        requests.push({ url, init })
        if (url.pathname.endsWith('/$metadata'))
          return new Response(v2DraftMetadata, { headers: { 'content-type': 'application/xml' } })
        if (init.method === 'GET')
          return jsonResponse({ d: { ActiveOrderID: 'SO-3', OrderDraftUUID: '00000000-0000-0000-0000-000000000006', IsActiveEntity: true, Name: 'Before' } })
        if (url.pathname.endsWith('/OrderEdit')) {
          operationOrder.push('edit')
          return jsonResponse({ d: { ActiveOrderID: 'SO-3', OrderDraftUUID: '00000000-0000-0000-0000-000000000006', IsActiveEntity: false, Name: 'Before' } })
        }
        if (init.method === 'MERGE') {
          operationOrder.push('property save')
          return new Response(null, { status: 204 })
        }
        if (url.pathname.endsWith('/OrderActivation')) {
          operationOrder.push('activate')
          return jsonResponse({ d: { ActiveOrderID: 'SO-3', OrderDraftUUID: '00000000-0000-0000-0000-000000000006', IsActiveEntity: true, Name: 'Saved before activation' } })
        }
        throw new Error(`Unexpected OData request: ${url}`)
      },
    })
    const context = new ODataContext('Orders(ActiveOrderID=\'SO-3\',OrderDraftUUID=guid\'00000000-0000-0000-0000-000000000006\')', {
      ActiveOrderID: 'SO-3',
      OrderDraftUUID: '00000000-0000-0000-0000-000000000006',
      IsActiveEntity: true,
      Name: 'Before',
    })
    const session = useODataV2DraftSession(model, context, 'Orders')
    await session.edit()
    const name = session.bindProperty<string>('Name')
    const write = name.setValue('Saved before activation')

    expect(await session.activate()).toBe('active')
    await write

    expect(operationOrder).toEqual(['edit', 'property save', 'activate'])
    const saveRequest = requests.find(request => request.init.method === 'MERGE')
    expect(saveRequest?.url.pathname).toContain('/Orders(ActiveOrderID=')
    expect(JSON.parse(String(saveRequest?.init.body))).toEqual({ Name: 'Saved before activation' })
    expect(context.getProperty('Name')).toBe('Saved before activation')
    name.destroy()
  })

  it('tracks V2 draft lock conflicts in the shared Vue session and resumes after the lock clears', async () => {
    let editAttempts = 0
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      csrfToken: 'test-token',
      fetch: async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const url = new URL(input.toString())
        if (url.pathname.endsWith('/$metadata'))
          return new Response(v2DraftMetadata, { headers: { 'content-type': 'application/xml' } })
        if (init.method === 'GET')
          return jsonResponse({ d: { ActiveOrderID: 'SO-2', OrderDraftUUID: '00000000-0000-0000-0000-000000000005', IsActiveEntity: true } })
        if (url.pathname.endsWith('/OrderEdit')) {
          editAttempts++
          if (editAttempts === 1)
            return jsonResponse({ error: { message: { value: 'Draft locked by user alice' } } }, 423)
          return jsonResponse({ d: { ActiveOrderID: 'SO-2', OrderDraftUUID: '00000000-0000-0000-0000-000000000005', IsActiveEntity: false } })
        }
        throw new Error(`Unexpected OData request: ${url}`)
      },
    })
    const context = new ODataContext('Orders(ActiveOrderID=\'SO-2\',OrderDraftUUID=guid\'00000000-0000-0000-0000-000000000005\')', {
      ActiveOrderID: 'SO-2',
      OrderDraftUUID: '00000000-0000-0000-0000-000000000005',
      IsActiveEntity: true,
    })
    const session = useODataV2DraftSession(model, context, 'Orders')

    expect(await session.edit()).toBe('locked')
    expect(session.lockedBy.value).toBe('alice')
    expect(session.error.value).toBeInstanceOf(ODataRequestError)
    expect(session.isActive.value).toBe(false)
    expect(await session.edit()).toBe('editing')
    expect(session.lockedBy.value).toBeUndefined()
    expect(session.error.value).toBeUndefined()
    expect(context.getProperty('IsActiveEntity')).toBe(false)
    expect(context.getPath()).not.toContain('IsActiveEntity=')
  })

  it('reads the lock owner when another user started a draft after the active context was loaded', async () => {
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async (resource) => {
        const url = new URL(String(resource))
        if (url.pathname.endsWith('/$metadata'))
          return new Response(draftMetadata, { headers: { 'content-type': 'application/xml', 'x-csrf-token': 'draft-token' } })
        if (url.pathname.endsWith('/com.example.Edit'))
          return jsonResponse({ error: { message: 'Draft already exists' } }, 409)
        expect(url.searchParams.get('$expand')).toBe('DraftAdministrativeData')
        return jsonResponse({ ID: 7, IsActiveEntity: true, HasDraftEntity: true, DraftAdministrativeData: { InProcessByUser: 'alice' } })
      },
    })
    const context = model.createContext('Products(ID=7,IsActiveEntity=true)', { ID: 7, IsActiveEntity: true, HasDraftEntity: false })
    const session = useODataDraftSession(model, context, 'Products')
    expect(await session.edit()).toBe('locked')
    expect(session.lockedBy.value).toBe('alice')
    expect(session.error.value).toMatchObject({ status: 409 })
  })

  it('exposes draft locks and takes over only after confirmed Edit with PreserveChanges false', async () => {
    const requests: Array<{ url: URL, init: RequestInit }> = []
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const url = new URL(input.toString())
        requests.push({ url, init })
        if (url.pathname.endsWith('/$metadata'))
          return new Response(draftMetadata, { headers: { 'content-type': 'application/xml', 'x-csrf-token': 'draft-token' } })
        if (url.pathname.endsWith('/com.example.Edit')) {
          if (JSON.parse(String(init.body)).PreserveChanges === false)
            return jsonResponse({ ID: 7, IsActiveEntity: false, InProcessByUser: 'current-user' })
          return jsonResponse({
            error: {
              message: { value: 'Draft is already locked.' },
              details: [{ message: 'Draft is locked by user alice' }],
            },
          }, 409)
        }
        if (url.pathname.endsWith('/com.example.Activate'))
          return jsonResponse({ ID: 7, IsActiveEntity: true })
        throw new Error(`Unexpected OData request: ${url}`)
      },
    })
    const context = new ODataContext('Products(ID=7,IsActiveEntity=true)', { ID: 7, IsActiveEntity: true })
    const session = useODataDraftSession(model, context, 'Products')

    expect(session.state.value).toBe('active')
    expect(await session.edit()).toBe('locked')
    expect(session.hasDraft.value).toBe(true)
    expect(session.isOwnDraft.value).toBe(false)
    expect(session.isActive.value).toBe(false)
    expect(session.lockedBy.value).toBe('alice')
    expect(session.error.value).toBeInstanceOf(ODataRequestError)
    expect(session.error.value).toMatchObject({
      status: 409,
      requestPath: 'Products(ID=7,IsActiveEntity=true)/com.example.Edit',
      payload: { error: { details: [{ message: 'Draft is locked by user alice' }] } },
    })

    expect(await session.takeover()).toBe('editing')
    expect(session.isOwnDraft.value).toBe(true)
    expect(session.lockedBy.value).toBeUndefined()
    expect(session.error.value).toBeUndefined()
    expect(context.getProperty('IsActiveEntity')).toBe(false)
    expect(await session.activate()).toBe('active')
    expect(session.hasDraft.value).toBe(false)
    expect(session.isActive.value).toBe(true)
    expect(context.getProperty('IsActiveEntity')).toBe(true)

    const actions = requests.filter(request => !request.url.pathname.endsWith('/$metadata'))
    expect(actions.map(request => request.url.pathname)).toEqual([
      '/odata/Products(ID=7,IsActiveEntity=true)/com.example.Edit',
      '/odata/Products(ID=7,IsActiveEntity=true)/com.example.Edit',
      '/odata/Products(ID=7,IsActiveEntity=false)/com.example.Activate',
    ])
    expect(JSON.parse(String(actions[0]?.init.body))).toEqual({ PreserveChanges: true })
    expect(JSON.parse(String(actions[1]?.init.body))).toEqual({ PreserveChanges: false })
  })

  const localLock = { acquireAction: 'com.example.Lock', releaseAction: 'com.example.Unlock' }

  it('restores local fields and saves root and child changes in one active changeset under a lock', async () => {
    const requests: { path: string, method?: string, body: string, etag: string | null, token: string | null }[] = []
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/local-edits/',
      csrfToken: 'draft-token',
      fetch: async (input, init) => {
        const path = new URL(String(input)).pathname.replace('/local-edits/', '')
        if (path === '$metadata')
          return new Response(draftMetadata)
        const headers = new Headers(init?.headers)
        requests.push({ path, method: init?.method, body: String(init?.body), etag: headers.get('If-Match'), token: headers.get('X-Edit-Lock') })
        if (path === '$batch')
          return multiChangeSetBatchResponse([2])
        if (init?.method === 'GET')
          return Response.json({ 'ID': 7, 'IsActiveEntity': true, 'Name': 'Local', '@odata.etag': '"active-2"' })
        return new Response(null, { status: 204 })
      },
    })
    const path = '/Products(ID=7,IsActiveEntity=true)'
    const active = model.createContext(path, { 'ID': 7, 'IsActiveEntity': true, 'Name': 'Original', '@odata.etag': '"active-1"' })
    const child = model.createContext('/Items(ID=1,IsActiveEntity=true)', { 'Amount': 1, 'IsActiveEntity': true, '@odata.etag': '"child-1"' })
    rememberBoundCollectionPath(child, `${path}/Items`)
    const options = { mode: 'local', localStorageScope: 'test-user', localLock } as const
    const first = useODataDraftEditor(model, active, 'Products', options)
    await first.edit()
    const firstField = first.session.bindProperty<string>('Name')
    await firstField.setValue('Local')
    await first.session.bindProperty<number>('Amount', {}, child).setValue(2)
    firstField.destroy()
    expect(first.session.hasDraft.value).toBe(false)
    expect(active.getProperty('Name')).toBe('Original')
    expect(child.getProperty('Amount')).toBe(1)
    expect(requests).toEqual([])

    const reopened = model.createContext(path, { ...active.getObject<ODataEntity>(), '@odata.etag': '"read-again"' })
    const second = useODataDraftEditor(model, reopened, 'Products', options)
    await second.edit()
    expect(second.session.pending.value).toBe(true)
    expect(second.session.context.value?.getProperty('Name')).toBe('Local')
    expect(second.session.acquireProperty!('Amount', child).binding.value.value).toBe(2)
    await second.submitDraftChanges()
    expect(requests).toEqual([])
    expect(await second.activate()).toBe('active')
    expect(second.session.pending.value).toBe(false)
    expect(reopened.getProperty('Name')).toBe('Local')
    const [acquire, batch, release] = requests
    expect(acquire?.token).toBeTruthy()
    expect(requests).toMatchObject([
      { path: 'Products(ID=7,IsActiveEntity=true)/com.example.Lock', method: 'POST', etag: '"active-1"' },
      { path: '$batch', method: 'POST' },
      { path: 'Products(ID=7,IsActiveEntity=true)/com.example.Unlock', method: 'POST', token: acquire?.token, etag: '*' },
      { path: 'Products(ID=7,IsActiveEntity=true)', method: 'GET' },
    ])
    expect(batch?.body).toContain('PATCH Products(ID=7,IsActiveEntity=true)')
    expect(batch?.body).toContain('PATCH Items(ID=1,IsActiveEntity=true)')
    expect(batch?.body).toContain('{"Name":"Local"}')
    expect(batch?.body).toContain('{"Amount":2}')
    expect(batch?.body.toLowerCase()).toContain('if-match: "child-1"')
    expect(batch?.body.toLowerCase()).toContain(`x-edit-lock: ${acquire?.token}`)
    expect(release?.token).toBe(acquire?.token)
    await second.edit()
    expect(second.session.pending.value).toBe(false)
  })

  it('retains browser changes on lock conflicts and releases a save lock after a failed active PATCH', async () => {
    const requests: string[] = []
    let conflict = true
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/local-retry/',
      csrfToken: 'draft-token',
      fetch: async (input, init) => {
        const path = new URL(String(input)).pathname.replace('/local-retry/', '')
        if (path === '$metadata')
          return new Response(draftMetadata)
        requests.push(`${init?.method} ${path}`)
        if (path.endsWith('.Lock') && conflict)
          return Response.json({ error: { message: 'Locked by alice' } }, { status: 423 })
        if (init?.method === 'PATCH')
          return Response.json({ error: { message: 'Check the name' } }, { status: 400 })
        return new Response(null, { status: 204 })
      },
    })
    // A service without draft support has no IsActiveEntity key.
    const context = model.createContext('/Products(7)', { Name: 'Original' })
    const session = useODataDraftSession(model, context, 'Products', { mode: 'local', localLock })
    await session.edit()
    await session.bindProperty<string>('Name').setValue('Local')
    await expect(session.activate()).rejects.toMatchObject({ status: 423 })
    expect(requests).toEqual(['POST Products(7)/com.example.Lock'])
    expect(session.lockedBy.value).toBe('alice')
    expect(session.state.value).toBe('editing')
    expect(session.pending.value).toBe(true)

    conflict = false
    requests.length = 0
    await expect(session.activate()).rejects.toMatchObject({ status: 400 })
    expect(requests).toEqual([
      'POST Products(7)/com.example.Lock',
      'PATCH Products(7)',
      'POST Products(7)/com.example.Unlock',
    ])
    expect(session.context.value?.getProperty('Name')).toBe('Local')
    requests.length = 0
    expect(await session.discard()).toBe('discarded')
    await session.edit()
    expect(session.context.value?.getProperty('Name')).toBe('Original')
    expect(session.pending.value).toBe(false)
    expect(requests).toEqual([])
  })

  it('reports a failed unlock after saving without replaying committed edits', async () => {
    let unlockAttempts = 0
    const paths: string[] = []
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/local-unlock/',
      csrfToken: 'draft-token',
      fetch: async (input, init) => {
        const path = new URL(String(input)).pathname
        if (path.endsWith('/$metadata'))
          return new Response(draftMetadata)
        paths.push(`${init?.method} ${path}`)
        if (path.endsWith('.Unlock') && ++unlockAttempts === 1)
          return Response.json({ error: { message: 'Try again' } }, { status: 503 })
        if (init?.method === 'GET')
          return Response.json({ Name: 'Saved' })
        return new Response(null, { status: 204 })
      },
    })
    const session = useODataDraftSession(model, model.createContext('/Products(7)', { Name: 'Original' }), 'Products', { mode: 'local', localLock })
    await session.edit()
    await session.bindProperty<string>('Name').setValue('Saved')
    await expect(session.activate()).rejects.toThrow('Changes were saved')
    expect(session.pending.value).toBe(false)
    expect(session.state.value).toBe('active')
    await session.edit()
    expect(await session.activate()).toBe('active')
    expect(unlockAttempts).toBe(2)
    expect(paths.filter(path => path.startsWith('PATCH'))).toEqual(['PATCH /local-unlock/Products(7)'])
  })

  it('only exposes draft sharing in collaborative mode and resolves the declared ShareAction', async () => {
    const metadata = draftMetadata
      .replace('<edm:Action Name="Prepare"', '<edm:Action Name="Share" IsBound="true"><edm:Parameter Name="bindingParameter" Type="Example.Product" /></edm:Action><edm:Action Name="Prepare"')
      .replace('<edm:PropertyValue Property="EditAction"', '<edm:PropertyValue Property="ShareAction" String="Example.Share" /><edm:PropertyValue Property="EditAction"')
    const requests: { path: string, body: unknown }[] = []
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/collaborative/',
      csrfToken: 'draft-token',
      fetch: async (input, init) => {
        const path = new URL(String(input)).pathname
        if (path.endsWith('/$metadata'))
          return new Response(metadata)
        requests.push({ path, body: JSON.parse(String(init?.body)) })
        return new Response(null, { status: 204 })
      },
    })
    const context = model.createContext('/Products(ID=7,IsActiveEntity=false)', { IsActiveEntity: false })
    expect(useODataDraftEditor(model, context, 'Products').share).toBeUndefined()
    const editor = useODataDraftEditor(model, context, 'Products', { mode: 'collaborative' })
    expect(requests).toEqual([])
    const users = [{ UserID: 'bob', UserAccessRole: 'O' }]
    expect(await editor.share?.({ Users: users })).toBe('editing')
    expect(requests).toEqual([{
      path: '/collaborative/Products(ID=7,IsActiveEntity=false)/com.example.Share',
      body: { Users: users, ShareAll: false, IsDeltaUpdate: true },
    }])
  })

  it('tracks and resets only the requested group and rolls back optimistic draft fields', async () => {
    const model = createODataV4Model({ serviceUrl: 'https://example.test/odata/', csrfToken: 'draft-token', groupId: '$direct' })
    const context = model.createContext('/Products(ID=7,IsActiveEntity=false)', { ID: 7, Name: 'Initial', IsActiveEntity: false })
    const editor = useODataDraftEditor(model, context, 'Products', { updateGroupId: 'draftEdits' })
    const otherGroup = useODataBatchGroup(model, 'unrelated')
    const field = editor.session.bindProperty<string>('Name')
    const first = expect(field.setValue('First')).rejects.toThrow('draftEdits')
    const second = expect(field.setValue('Second')).rejects.toThrow('draftEdits')
    const unrelated = expect(model.update('/Products(2)', { Name: 'Other' }, { groupId: otherGroup.id })).rejects.toThrow('unrelated')

    expect(editor.batch.state.value).toEqual({ queued: 2, inFlight: 0 })
    expect(otherGroup.state.value.queued).toBe(1)
    await editor.batch.reset()
    await Promise.all([first, second])
    await editor.session.submitChanges()
    expect(context.getProperty('Name')).toBe('Initial')
    expect(otherGroup.state.value.queued).toBe(1)
    expect(editor.indicator.value).toBe('Clear')
    await otherGroup.reset()
    await unrelated
    field.destroy()
  })

  it('coalesces a named V4 draft group into one conditional PATCH per entity', async () => {
    const bodies: string[] = []
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata/',
      groupId: '$direct',
      csrfToken: 'draft-token',
      fetch: async (input, init) => {
        const url = new URL(String(input))
        if (url.pathname.endsWith('/$metadata'))
          return new Response(draftMetadata)
        expect(url.pathname).toBe('/odata/$batch')
        bodies.push(String(init?.body))
        return batchResponse(200, 'OK', JSON.stringify({ '@odata.etag': `W/"${bodies.length + 1}"` }))
      },
    })
    const context = model.createContext('/Products(ID=7,IsActiveEntity=false)', {
      'ID': 7,
      'IsActiveEntity': false,
      'Name': 'Initial',
      'Quantity': 1,
      '@odata.etag': 'W/"1"',
    })
    const editor = useODataDraftEditor(model, context, 'Products', { updateGroupId: 'draftEdits' })
    const name = editor.session.bindProperty<string>('Name')
    const quantity = editor.session.bindProperty<number>('Quantity')
    const changes = [name.setValue('Changed'), quantity.setValue(2)]
    await editor.submitDraftChanges()
    await Promise.all(changes)

    expect(bodies[0]?.match(/PATCH /g)).toHaveLength(1)
    expect(bodies[0]).toContain('if-match: W/"1"')
    expect(bodies[0]).toContain('{"Name":"Changed","Quantity":2}')
    expect(context.getProperty('@odata.etag')).toBe('W/"2"')

    const next = name.setValue('Changed again')
    await editor.submitDraftChanges()
    await next
    expect(bodies[1]).toContain('if-match: W/"2"')
    name.destroy()
    quantity.destroy()
  })

  it('refreshes the union of draft field side effects after a named batch succeeds', async () => {
    const requests: URL[] = []
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata/',
      groupId: '$direct',
      csrfToken: 'draft-token',
      fetch: async (input) => {
        const url = new URL(String(input))
        if (url.pathname.endsWith('/$metadata'))
          return new Response(draftMetadata)
        requests.push(url)
        if (url.pathname.endsWith('/$batch'))
          return batchResponse(200, 'OK', JSON.stringify({ '@odata.etag': 'W/"2"' }))
        return jsonResponse({ Total: 12, Status: 'Repriced' })
      },
    })
    const context = model.createContext('/Products(ID=7,IsActiveEntity=false)', { ID: 7, IsActiveEntity: false, Name: 'Before', Quantity: 1, Total: 6 })
    const editor = useODataDraftEditor(model, context, 'Products', { updateGroupId: 'draftEdits' })
    const name = editor.session.bindProperty<string>('Name', { internalType: 'raw' })
    const quantity = editor.session.bindProperty<number>('Quantity', { internalType: 'raw' })
    try {
      const writes = [
        name.setExternalValue('After', [{ $PropertyPath: 'Status' }]),
        quantity.setExternalValue(2, [{ $PropertyPath: 'Total' }, { $PropertyPath: 'Status' }]),
      ]
      expect(requests).toEqual([])
      await editor.submitDraftChanges()
      expect(await Promise.all(writes)).toEqual([true, true])
      expect(requests.map(url => url.pathname)).toEqual(['/odata/$batch', '/odata/Products(ID=7,IsActiveEntity=false)'])
      expect(requests[1]?.searchParams.get('$select')?.split(',').sort()).toEqual(['Status', 'Total'])
      expect(context.object.value).toMatchObject({ Name: 'After', Quantity: 2, Total: 12, Status: 'Repriced' })
    }
    finally {
      name.destroy()
      quantity.destroy()
    }
  })

  it('keeps newer writes when an earlier field side-effect response arrives late', async () => {
    const readStarted = Promise.withResolvers<void>()
    const sideEffect = Promise.withResolvers<Response>()
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata/',
      groupId: '$direct',
      csrfToken: 'draft-token',
      fetch: async (input, init) => {
        const url = new URL(String(input))
        if (url.pathname.endsWith('/$metadata'))
          return new Response(draftMetadata)
        if (init?.method === 'PATCH')
          return new Response(null, { status: 204 })
        readStarted.resolve()
        return sideEffect.promise
      },
    })
    const context = model.createContext('/Products(ID=7,IsActiveEntity=false)', { Name: 'Before', Code: 'Old', Total: 6 })
    const name = model.bindProperty<string>('Name', context, { internalType: 'raw' })
    const code = model.bindProperty<string>('Code', context, { internalType: 'raw' })
    try {
      const first = name.setExternalValue('After', ['Code', 'Total'])
      await readStarted.promise
      await expect(code.setExternalValue('New')).resolves.toBe(true)
      sideEffect.resolve(jsonResponse({ Code: 'Old', Total: 12 }))
      await expect(first).resolves.toBe(true)
      expect(context.object.value).toMatchObject({ Name: 'After', Code: 'New', Total: 12 })
    }
    finally {
      name.destroy()
      code.destroy()
    }
  })

  it('reports a failed side-effect read separately from the successful field write', async () => {
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata/',
      groupId: '$direct',
      csrfToken: 'draft-token',
      fetch: async (input, init) => {
        if (new URL(String(input)).pathname.endsWith('/$metadata'))
          return new Response(draftMetadata)
        if (init?.method === 'PATCH')
          return new Response(null, { status: 204 })
        return jsonResponse({ error: { message: 'Read unavailable' } }, 503)
      },
    })
    const context = model.createContext('/Products(ID=7,IsActiveEntity=false)', { Code: 'Before' })
    const code = model.bindProperty<string>('Code', context, { internalType: 'raw' })
    try {
      await expect(code.setExternalValue('After', ['Total'])).resolves.toBe(true)
      expect(code.error.value).toBeUndefined()
      expect(code.sideEffectError.value?.message).toContain('Read unavailable')
      expect(context.getProperty('Code')).toBe('After')
    }
    finally {
      code.destroy()
    }
  })

  it('uses the latest ETag for consecutive edits on a bound V4 draft child', async () => {
    const name = 'Items(ID=2,IsActiveEntity=false)'
    const parent = '/Products(ID=7,IsActiveEntity=false)'
    const etags: Array<string | null> = []
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata/',
      groupId: '$direct',
      updateGroupId: '$direct',
      csrfToken: 'draft-token',
      fetch: async (input, init) => {
        if (new URL(String(input)).pathname.endsWith('/$metadata'))
          return new Response(draftMetadata)
        if (init?.method === 'PATCH') {
          expect(new URL(String(input)).pathname).toBe(`/odata${parent}/${name}`)
          etags.push(new Headers(init.headers).get('If-Match'))
          return jsonResponse({ '@odata.etag': `W/"${etags.length + 1}"` })
        }
        return jsonResponse({ value: [{ '@odata.id': `${parent.slice(1)}/${name}`, '@odata.etag': 'W/"1"', 'ID': 2, 'IsActiveEntity': false, 'Name': 'Before' }] })
      },
    })
    const root = model.createContext(parent, { ID: 7, IsActiveEntity: false })
    const list = model.bindList(`${parent}/Items`)
    const [child] = await list.requestContexts(0, 1)
    const draft = useODataDraftSession(model, root, 'Products')
    const field = draft.bindProperty<string>('Name', {}, child)
    await field.setValue('Changed')
    await field.setValue('Changed again')
    expect(etags).toEqual(['W/"1"', 'W/"2"'])
    expect(child?.getProperty('@odata.etag')).toBe('W/"3"')
    field.destroy()
    list.destroy()
  })

  it('flushes bound draft fields before invoking PreparationAction', async () => {
    const operationOrder: string[] = []
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      csrfToken: 'prepare-token',
      fetch: async (input: RequestInfo | URL, _init: RequestInit = {}) => {
        const url = new URL(input.toString())
        if (url.pathname.endsWith('/$metadata'))
          return new Response(draftMetadata, { headers: { 'content-type': 'application/xml' } })
        if (url.pathname.endsWith('/$batch')) {
          operationOrder.push('property batch')
          return batchResponse()
        }
        if (url.pathname.endsWith('/com.example.Prepare')) {
          operationOrder.push('prepare')
          return jsonResponse({ ID: 12, Name: 'Prepared', IsActiveEntity: false })
        }
        throw new Error(`Unexpected OData request: ${url}`)
      },
    })
    const context = new ODataContext('Products(ID=12,IsActiveEntity=false)', { ID: 12, Name: 'Before', IsActiveEntity: false })
    const session = useODataDraftSession(model, context, 'Products')
    const name = session.bindProperty<string>('Name')
    const write = name.setValue('Changed')

    expect(await session.prepare()).toBe('editing')
    await write
    expect(operationOrder).toEqual(['property batch', 'prepare'])
    const action = (await model.getDraftActions('Products'))
    expect(action?.prepare).toBe('com.example.Prepare')
    expect(context.getProperty('Name')).toBe('Prepared')
  })

  it('resumes an expired locked draft with PreserveChanges true', async () => {
    const requests: Array<{ url: URL, init: RequestInit }> = []
    let editAttempts = 0
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const url = new URL(input.toString())
        requests.push({ url, init })
        if (url.pathname.endsWith('/$metadata'))
          return new Response(draftMetadata, { headers: { 'content-type': 'application/xml', 'x-csrf-token': 'draft-token' } })
        if (url.pathname.endsWith('/com.example.Edit')) {
          editAttempts++
          if (editAttempts === 1) {
            return jsonResponse({
              error: {
                message: { value: 'Draft is locked.' },
                details: [{ message: 'Draft is locked by user alice' }],
              },
            }, 423)
          }
          return jsonResponse({ ID: 7, Name: 'Preserved draft', IsActiveEntity: false })
        }
        throw new Error(`Unexpected OData request: ${url}`)
      },
    })
    const context = new ODataContext('Products(ID=7,IsActiveEntity=true)', { ID: 7, IsActiveEntity: true })
    const session = useODataDraftSession(model, context, 'Products')

    expect(await session.edit()).toBe('locked')
    expect(session.lockedBy.value).toBe('alice')
    expect(await session.edit()).toBe('editing')
    expect(session.error.value).toBeUndefined()
    expect(session.lockedBy.value).toBeUndefined()
    expect(session.isOwnDraft.value).toBe(true)
    expect(context.path).toBe('Products(ID=7,IsActiveEntity=false)')
    expect(context.getProperty('Name')).toBe('Preserved draft')

    const actions = requests.filter(request => !request.url.pathname.endsWith('/$metadata'))
    expect(actions).toHaveLength(2)
    expect(actions.every(action => JSON.parse(String(action.init.body)).PreserveChanges === true)).toBe(true)
    expect(actions.map(action => action.url.pathname)).toEqual([
      '/odata/Products(ID=7,IsActiveEntity=true)/com.example.Edit',
      '/odata/Products(ID=7,IsActiveEntity=true)/com.example.Edit',
    ])
  })

  it('shares a draft field across mounts until the last consumer and pending commit are gone', async () => {
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      csrfToken: 'draft-token',
      fetch: async (resource) => {
        if (String(resource).endsWith('/$metadata'))
          return new Response(draftMetadata)
        return batchResponse()
      },
    })
    const context = model.createContext('Products(ID=8,IsActiveEntity=false)', { ID: 8, Name: 'Original', IsActiveEntity: false })
    const session = useODataDraftSession(model, context, 'Products', { updateGroupId: 'drafts' })
    const first = session.acquireProperty!('Name')
    const second = session.acquireProperty!('Name')
    expect(first.binding).toBe(second.binding)
    first.release()
    first.release()

    const committed = second.commit('New value')
    second.release()
    const remounted = session.acquireProperty!('Name')
    expect(remounted.binding).toBe(second.binding)
    await vi.waitFor(() => expect(model.getBatchGroupState('drafts').queued).toBe(1))
    remounted.release()
    await session.submitChanges()
    expect(await committed).toBe(true)

    const clean = session.acquireProperty!('Name')
    expect(clean.binding).not.toBe(first.binding)
    expect(clean.binding.value.value).toBe('New value')
    clean.release()
  })

  it('discards only queued writes for the current draft when two editors share a group', async () => {
    const requests: Array<{ url: URL, init: RequestInit }> = []
    const operationOrder: string[] = []
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const url = new URL(input.toString())
        requests.push({ url, init })
        if (url.pathname.endsWith('/$metadata'))
          return new Response(draftMetadata, { headers: { 'content-type': 'application/xml', 'x-csrf-token': 'draft-token' } })
        if (url.pathname.endsWith('/$batch')) {
          operationOrder.push('property batch')
          return batchResponse()
        }
        operationOrder.push('discard')
        return new Response(null, { status: 204 })
      },
    })
    const context = model.createContext('Products(ID=8,IsActiveEntity=false)', { ID: 8, Name: 'Original', IsActiveEntity: false })
    const other = model.createContext('Products(ID=9,IsActiveEntity=false)', { ID: 9, Name: 'Other', IsActiveEntity: false })
    const session = useODataDraftSession(model, context, 'Products', { updateGroupId: 'drafts' })
    const otherSession = useODataDraftSession(model, other, 'Products', { updateGroupId: 'drafts' })
    const name = session.bindProperty<string>('Name')
    const write = name.setValue('Discarded change').catch(error => error)
    const otherWrite = otherSession.bindProperty<string>('Name').setValue('Keep this change')

    expect(session.state.value).toBe('editing')
    expect(await session.discard()).toBe('discarded')
    expect(await write).toBeInstanceOf(ODataBatchResetError)
    expect(context.getProperty('Name')).toBe('Original')
    expect(session.context.value).toBeUndefined()
    expect(session.hasDraft.value).toBe(false)
    expect(session.isActive.value).toBe(true)
    expect(operationOrder).toEqual(['discard'])
    expect(model.getBatchGroupState('drafts').queued).toBe(1)
    const discard = requests.find(request => request.url.pathname.endsWith('/com.example.Discard'))
    expect(discard?.url.pathname).toBe('/odata/Products(ID=8,IsActiveEntity=false)/com.example.Discard')
    expect(JSON.parse(String(discard?.init.body))).toEqual({})

    await otherSession.submitChanges()
    await otherWrite
    const batch = String(requests.find(request => request.url.pathname.endsWith('/$batch'))?.init.body)
    expect(batch).toContain(JSON.stringify({ Name: 'Keep this change' }))
    expect(batch).not.toContain('Discarded change')
  })

  it.each(['drafts', '$direct'])('waits for a sent %s write, cancels the next write and uses the new ETag to discard', async (groupId) => {
    const reply = Promise.withResolvers<Response>()
    const requestSent = Promise.withResolvers<void>()
    const deleteDraft = vi.fn()
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      csrfToken: 'draft-token',
      fetch: async (resource, init = {}) => {
        const url = new URL(String(resource))
        if (url.pathname.endsWith('/$metadata'))
          return new Response(draftMetadata, { headers: { 'content-type': 'application/xml' } })
        if (init.method === 'DELETE') {
          deleteDraft(new Headers(init.headers).get('If-Match'))
          return new Response(null, { status: 204 })
        }
        requestSent.resolve()
        return reply.promise
      },
    })
    const context = model.createContext('Products(ID=8,IsActiveEntity=false)', {
      'ID': 8,
      'Name': 'Original',
      'IsActiveEntity': false,
      '@odata.etag': 'W/"before-write"',
    })
    const session = useODataDraftSession(model, context, 'Products', { updateGroupId: groupId, discardMethod: 'DELETE' })
    const field = session.bindProperty<string>('Name')
    const write = field.setValue('Submitted')
    const batch = groupId !== '$direct' ? model.submitBatch(groupId) : undefined
    await requestSent.promise

    const queued = field.setValue('Unsubmitted').catch(error => error)
    const discard = session.discard()
    await nextTick()
    expect(deleteDraft).not.toHaveBeenCalled()
    const update = { 'Name': 'Submitted', '@odata.etag': 'W/"after-write"' }
    reply.resolve(batch ? batchResponse(200, 'OK', JSON.stringify(update)) : jsonResponse(update))

    expect(await discard).toBe('discarded')
    await Promise.all([write, batch])
    expect(await queued).toBeInstanceOf(ODataBatchResetError)
    expect(deleteDraft).toHaveBeenCalledExactlyOnceWith('W/"after-write"')
  })

  it('allows new edits when the service rejects discard and keeps the draft editable', async () => {
    const deletion = Promise.withResolvers<Response>()
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      csrfToken: 'draft-token',
      fetch: async (resource, init = {}) => {
        const url = new URL(String(resource))
        if (url.pathname.endsWith('/$metadata'))
          return new Response(draftMetadata, { headers: { 'content-type': 'application/xml' } })
        if (init.method === 'DELETE')
          return deletion.promise
        return batchResponse()
      },
    })
    const context = model.createContext('Products(ID=8,IsActiveEntity=false)', { ID: 8, Name: 'Original', IsActiveEntity: false })
    const session = useODataDraftSession(model, context, 'Products', { updateGroupId: 'drafts', discardMethod: 'DELETE' })
    const name = session.bindProperty<string>('Name')
    const write = name.setValue('Unsubmitted').catch(error => error)
    const discard = session.discard().catch(error => error)
    const replacement = session.bindProperty<string>('Name')

    expect(await write).toBeInstanceOf(ODataBatchResetError)
    await expect(replacement.setValue('Late edit')).rejects.toBeInstanceOf(ODataBatchResetError)
    deletion.resolve(jsonResponse({ error: { message: 'Discard was rejected' } }, 400))

    expect(await discard).toMatchObject({ status: 400 })
    expect(session.state.value).toBe('editing')
    expect(context.getProperty('Name')).toBe('Original')
    name.destroy()
    const nextWrite = replacement.setValue('New edit')
    await session.submitChanges()
    await nextWrite
    expect(context.getProperty('Name')).toBe('New edit')
  })

  it('flushes reactive draft properties before activating the draft', async () => {
    const operationOrder: string[] = []
    const batchBodies: string[] = []
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      csrfToken: 'draft-save-token',
      fetch: async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const url = new URL(input.toString())
        if (url.pathname.endsWith('/$metadata'))
          return new Response(draftMetadata, { headers: { 'content-type': 'application/xml' } })
        if (url.pathname.endsWith('/com.example.Edit')) {
          operationOrder.push('edit')
          return jsonResponse({ 'ID': 9, 'Name': 'Before', 'IsActiveEntity': false, '@odata.etag': 'W/"before-write"' })
        }
        if (url.pathname.endsWith('/$batch')) {
          operationOrder.push('property batch')
          batchBodies.push(String(init.body))
          return batchResponse(200, 'OK', JSON.stringify({ '@odata.etag': 'W/"after-write"' }))
        }
        if (url.pathname.endsWith('/com.example.Activate')) {
          operationOrder.push('activate')
          expect(new Headers(init.headers).get('If-Match')).toBe('W/"after-write"')
          return jsonResponse({ ID: 9, IsActiveEntity: true })
        }
        throw new Error(`Unexpected OData request: ${url}`)
      },
    })
    const context = model.createContext('Products(ID=9,IsActiveEntity=true)', { ID: 9, Name: 'Before', IsActiveEntity: true })
    const session = useODataDraftSession(model, context, 'Products')
    expect(await session.edit()).toBe('editing')
    expect(context.path).toBe('Products(ID=9,IsActiveEntity=false)')
    const name = session.bindProperty<string>('Name')
    const write = name.setValue('Saved before activate')

    expect(name.value.value).toBe('Saved before activate')
    expect(await session.activate()).toBe('active')
    await write

    expect(operationOrder).toEqual(['edit', 'property batch', 'activate'])
    expect(batchBodies[0]).toContain('PATCH Products(ID=9,IsActiveEntity=false) HTTP/1.1')
    expect(batchBodies[0]).toContain(JSON.stringify({ Name: 'Saved before activate' }))
    expect(context.getProperty('IsActiveEntity')).toBe(true)
    expect(context.path).toBe('Products(ID=9,IsActiveEntity=true)')
    await expect(name.setValue('After activate')).rejects.toThrow('destroyed OData property binding')
  })

  it('keeps flush pending while an older write from another group is still in flight', async () => {
    const firstResponse = Promise.withResolvers<Response>()
    const firstSent = Promise.withResolvers<void>()
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      csrfToken: 'draft-token',
      fetch: async (_resource, init) => {
        if (String(init?.body).includes('Earlier edit')) {
          firstSent.resolve()
          return firstResponse.promise
        }
        return batchResponse()
      },
    })
    const context = model.createContext('Products(ID=8,IsActiveEntity=false)', { ID: 8, Name: 'Original', IsActiveEntity: false })
    const field = model.bindProperty('Name', context)
    const earlier = field.setValue('Earlier edit', { groupId: 'firstGroup' })
    const firstBatch = model.submitBatch('firstGroup')
    await firstSent.promise

    const newer = field.setValue('Newer edit', { groupId: 'secondGroup' })
    const flushed = vi.fn()
    const flush = field.flush().then(flushed)
    await newer
    expect(flushed).not.toHaveBeenCalled()

    firstResponse.resolve(batchResponse())
    await Promise.all([earlier, firstBatch, flush])
    expect(flushed).toHaveBeenCalledOnce()
  })

  it('waits for asynchronous field input and activates the latest value after the batch', async () => {
    const firstInput = Promise.withResolvers<string>()
    const requests: string[] = []
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      csrfToken: 'draft-token',
      fetch: async (resource, init) => {
        const url = new URL(String(resource))
        if (url.pathname.endsWith('/$metadata'))
          return new Response(draftMetadata)
        if (url.pathname.endsWith('/$batch')) {
          requests.push(String(init?.body))
          return batchResponse(200, 'OK', JSON.stringify({ '@odata.etag': 'W/"updated"' }))
        }
        expect(url.pathname).toContain('com.example.Activate')
        expect(new Headers(init?.headers).get('If-Match')).toBe('W/"updated"')
        requests.push('activate')
        return jsonResponse({ ID: 8, Name: 'Latest', IsActiveEntity: true })
      },
    })
    const context = model.createContext('Products(ID=8,IsActiveEntity=false)', { ID: 8, Name: 'Original', IsActiveEntity: false })
    const session = useODataDraftSession(model, context, 'Products', { updateGroupId: 'drafts' })
    const field = session.acquireProperty!('Name')
    field.binding.setType({
      formatValue: value => value,
      parseValue: value => value === 'Slow' ? firstInput.promise : value,
      validateValue: () => undefined,
    })
    const slow = field.commit('Slow')
    const latest = field.commit('Latest')
    const save = session.activate()
    await nextTick()
    expect(requests).toHaveLength(0)
    firstInput.resolve('First')
    expect(await save).toBe('active')
    await Promise.all([slow, latest])
    expect(requests).toHaveLength(2)
    expect(requests[0]).toContain(JSON.stringify({ Name: 'Latest' }))
    expect(requests[0]).not.toContain(JSON.stringify({ Name: 'First' }))
    expect(requests[1]).toBe('activate')
  })

  it('keeps other field edits queued when validation blocks draft save', async () => {
    const validation = Promise.withResolvers<void>()
    const writes: string[] = []
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      csrfToken: 'draft-token',
      fetch: async (resource, init) => {
        const url = new URL(String(resource))
        if (url.pathname.endsWith('/$metadata'))
          return new Response(draftMetadata)
        expect(url.pathname).toContain('$batch')
        writes.push(String(init?.body))
        return batchResponse()
      },
    })
    const context = model.createContext('Products(ID=8,IsActiveEntity=false)', { ID: 8, Name: 'Original', IsActiveEntity: false })
    const session = useODataDraftSession(model, context, 'Products', { updateGroupId: 'drafts' })
    const name = session.bindProperty('Name', {
      type: {
        formatValue: value => value,
        parseValue: value => value,
        validateValue: value => value === 'Invalid' ? validation.promise : undefined,
      },
    })
    const invalid = name.setRawValue('Invalid').catch(error => error)
    const other = session.bindProperty('Description').setValue('Unsubmitted description')
    const save = session.activate().catch(error => error)
    await nextTick()
    validation.reject(new Error('Invalid name'))
    expect(await save).toMatchObject({ message: 'Invalid name' })
    expect(await invalid).toMatchObject({ message: 'Invalid name' })
    expect(session.state.value).toBe('editing')
    expect(writes).toHaveLength(0)
    expect(model.getBatchGroupState('drafts').queued).toBe(1)

    const corrected = name.setRawValue('Corrected')
    const submit = session.submitChanges()
    expect(session.loading.value).toBe(true)
    await expect(session.discard()).rejects.toThrow('An OData draft operation is already in progress')
    await submit
    expect(session.loading.value).toBe(false)
    await Promise.all([corrected, other])
    expect(writes[0]).toContain('Corrected')
    expect(writes[0]).toContain('Unsubmitted description')
    expect(session.saveError.value).toBeUndefined()
    expect(session.error.value).toBeUndefined()
  })

  it('discards without waiting for a validator and ignores its late result after a rejected discard', async () => {
    const validation = Promise.withResolvers<void>()
    const started = Promise.withResolvers<void>()
    const requests: string[] = []
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      csrfToken: 'draft-token',
      fetch: async (resource, init) => {
        if (String(resource).endsWith('/$metadata'))
          return new Response(draftMetadata)
        requests.push(init?.method ?? 'GET')
        return init?.method === 'DELETE' ? jsonResponse({ error: { message: 'Discard rejected' } }, 400) : batchResponse()
      },
    })
    const context = model.createContext('Products(ID=8,IsActiveEntity=false)', { ID: 8, Name: 'Original', IsActiveEntity: false })
    const session = useODataDraftSession(model, context, 'Products', { updateGroupId: 'drafts', discardMethod: 'DELETE' })
    const name = session.bindProperty('Name', {
      type: {
        formatValue: value => value,
        parseValue: value => value,
        validateValue: (value) => {
          if (value === 'Slow') {
            started.resolve()
            return validation.promise
          }
        },
      },
    })
    const pending = name.setExternalValue('Slow').catch(error => error)
    await started.promise
    await expect(session.discard()).rejects.toMatchObject({ status: 400 })
    expect(await pending).toBeInstanceOf(ODataBatchResetError)
    expect(requests).toEqual(['DELETE'])
    const corrected = name.setExternalValue('New input')
    await session.submitChanges()
    await corrected

    validation.resolve()
    await nextTick()
    expect(context.getProperty('Name')).toBe('New input')
    expect(model.getBatchGroupState('drafts').queued).toBe(0)
  })

  it('exposes reactive pending and property-save error state from a draft session', async () => {
    let completeFirstWrite!: (response: Response) => void
    const firstWrite = new Promise<Response>((resolve) => {
      completeFirstWrite = resolve
    })
    let writeCount = 0
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      csrfToken: 'draft-save-state-token',
      updateGroupId: '$direct',
      fetch: async (_input: RequestInfo | URL, init: RequestInit = {}) => {
        if (init.method === 'PATCH' && ++writeCount === 1)
          return firstWrite
        if (init.method === 'PATCH') {
          return new Response(JSON.stringify({ error: { message: { value: 'Draft field could not be saved.' } } }), {
            status: 400,
            headers: { 'content-type': 'application/json' },
          })
        }
        throw new Error(`Unexpected request: ${init.method ?? 'GET'}`)
      },
    })
    const context = new ODataContext('Products(ID=11,IsActiveEntity=false)', { ID: 11, Name: 'Before', IsActiveEntity: false })
    const session = useODataDraftSession(model, context, 'Products')
    const name = session.bindProperty<string>('Name')

    try {
      const pendingWrite = name.setValue('Saving')
      expect(session.pending.value).toBe(true)
      completeFirstWrite(new Response(null, { status: 204 }))
      await pendingWrite
      expect(session.pending.value).toBe(false)
      expect(session.saveError.value).toBeUndefined()

      await expect(name.setValue('Rejected')).rejects.toMatchObject({ status: 400 })
      expect(session.pending.value).toBe(false)
      expect(session.saveError.value?.message).toContain('Draft field could not be saved.')
      expect(session.error.value).toBeUndefined()
    }
    finally {
      name.destroy()
    }
  })

  it('creates a persisted RAP draft and returns a context built from CSDL composite keys', async () => {
    const requests: Array<{ url: URL, init: RequestInit }> = []
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const url = new URL(input.toString())
        requests.push({ url, init })
        if (url.pathname.endsWith('/$metadata'))
          return new Response(draftMetadata, { headers: { 'content-type': 'application/xml', 'x-csrf-token': 'create-token' } })
        return jsonResponse({ ID: 8, Code: 'O\'Brien', Name: 'New draft', IsActiveEntity: false, DraftUUID: 'draft-8' }, 201)
      },
    })

    const context = await model.createDraft<{ ID: number, Code: string, Name: string, IsActiveEntity: boolean }>(
      'Products',
      { Name: 'New draft', IsActiveEntity: true },
    )

    expect(context.path).toBe('Products(ID=8,Code=\'O\'\'Brien\',IsActiveEntity=false)')
    expect(context.isAddressable).toBe(true)
    expect(context.getProperty('DraftUUID')).toBe('draft-8')
    const createRequest = requests.find(request => request.init.method === 'POST')!
    expect(createRequest.url.pathname).toBe('/odata/Products')
    expect(new Headers(createRequest.init.headers).get('Prefer')).toBe('return=representation')
    expect(new Headers(createRequest.init.headers).get('x-csrf-token')).toBe('create-token')
    expect(JSON.parse(String(createRequest.init.body))).toEqual({ Name: 'New draft' })
  })

  it('creates a RAP draft through the collection-bound NewAction and loads service defaults', async () => {
    const requests: Array<{ url: URL, init: RequestInit }> = []
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const url = new URL(input.toString())
        requests.push({ url, init })
        if (url.pathname.endsWith('/$metadata'))
          return new Response(draftMetadata, { headers: { 'content-type': 'application/xml', 'x-csrf-token': 'new-action-token' } })
        if (url.pathname.includes('.GetCreateDefaults('))
          return jsonResponse({ Category: 'Service', Region: 'ServiceRegion', Comment: 'ServiceComment', Priority: 7 })
        return jsonResponse({ ID: 9, Code: 'ACTION', Name: 'Action draft', IsActiveEntity: false }, 200)
      },
    })

    const context = await model.createDraftWithNewAction<{ ID: number, Code: string, Name: string, IsActiveEntity: boolean }>(
      'Products',
      { Category: 'Office' },
      {
        defaultValues: { Category: 'Backend', Region: 'backend-region', Comment: 'backend-comment' },
        parameterContext: { UserDefaults: { Region: 'DE' } },
      },
    )

    expect(context.path).toBe('Products(ID=9,Code=\'ACTION\',IsActiveEntity=false)')
    expect(context.getProperty('Name')).toBe('Action draft')
    const defaultsRequest = requests.find(request => request.url.pathname.includes('.GetCreateDefaults('))!
    expect(defaultsRequest.url.pathname).toContain('/odata/Products/com.example.GetCreateDefaults(Category=\'Office\',Region=\'DE\',Comment=\'new\')')
    expect(defaultsRequest.init.method).toBe('GET')
    const actionRequest = requests.find(request => request.init.method === 'POST')!
    expect(actionRequest.url.pathname).toBe('/odata/Products/com.example.CreateProduct')
    expect(actionRequest.init.method).toBe('POST')
    expect(JSON.parse(String(actionRequest.init.body))).toEqual({ Category: 'Office', Region: 'DE', Comment: 'new', Priority: 7 })
    expect(new Headers(actionRequest.init.headers).get('x-csrf-token')).toBe('new-action-token')
    expect(new Headers(actionRequest.init.headers).get('Prefer')).toBeNull()
    expect(requests.filter(request => request.url.pathname.endsWith('/$metadata'))).toHaveLength(1)
  })

  it('reads NewAction parameter facets, required state, defaults and the backend defaults function', async () => {
    const requests: URL[] = []
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async (input: RequestInfo | URL) => {
        const url = new URL(input.toString())
        requests.push(url)
        if (url.pathname.endsWith('/$metadata'))
          return new Response(draftMetadata, { headers: { 'content-type': 'application/xml' } })
        return jsonResponse({ Category: 'Service', Region: 'ServiceRegion', Comment: 'ServiceComment', Priority: 7 })
      },
    })

    await expect(model.getDraftNewActionMetadata('Products')).resolves.toEqual({
      actionPath: 'Products/com.example.CreateProduct',
      importName: 'CreateProduct',
      actionName: 'com.example.CreateProduct',
      defaultValuesFunction: 'Example.GetCreateDefaults',
      parameters: [
        {
          name: 'Category',
          type: 'Edm.String',
          nullable: false,
          collection: false,
          optional: false,
          mandatory: true,
          hidden: false,
          label: 'Product category',
          maxLength: 40,
          defaultValue: { kind: 'literal', value: 'Hardware' },
        },
        {
          name: 'Region',
          type: 'Edm.String',
          nullable: true,
          collection: false,
          optional: false,
          mandatory: false,
          hidden: false,
          defaultValue: { kind: 'path', value: '/UserDefaults/Region' },
        },
        {
          name: 'Comment',
          type: 'Edm.String',
          nullable: true,
          collection: false,
          optional: true,
          mandatory: false,
          hidden: false,
          defaultValue: { kind: 'literal', value: 'new' },
        },
        {
          name: 'Priority',
          type: 'Edm.Int32',
          nullable: true,
          collection: false,
          optional: false,
          mandatory: false,
          hidden: false,
        },
      ],
    })
    await model.getDraftNewActionMetadata('Products')
    await expect(model.getDraftNewActionParameterDefaults('Products', {
      defaultValues: { Category: 'Backend', Region: 'backend-region' },
      parameterContext: { UserDefaults: { Region: 'DE' } },
    })).resolves.toEqual({ Category: 'Hardware', Region: 'DE', Comment: 'new', Priority: 7 })
    expect(requests.filter(url => url.pathname.endsWith('/$metadata'))).toHaveLength(1)
    expect(requests.filter(url => url.pathname.includes('.GetCreateDefaults('))).toHaveLength(1)
  })

  it('rejects missing mandatory NewAction parameters before invoking the service action', async () => {
    const requests: URL[] = []
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async (input: RequestInfo | URL) => {
        const url = new URL(input.toString())
        requests.push(url)
        return url.pathname.endsWith('/$metadata')
          ? new Response(draftMetadata, { headers: { 'content-type': 'application/xml' } })
          : jsonResponse({ ID: 3, Code: 'INVALID', IsActiveEntity: false })
      },
    })

    await expect(model.createDraftWithNewAction('Products', { Category: null })).rejects.toThrow('Missing mandatory NewAction parameter: Category.')
    expect(requests.map(url => url.pathname)).toEqual(['/odata/$metadata'])
  })

  it('provides a reactive Vue setup flow for NewAction parameter forms', async () => {
    const requests: Array<{ url: URL, init: RequestInit }> = []
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const url = new URL(input.toString())
        requests.push({ url, init })
        if (url.pathname.endsWith('/$metadata'))
          return new Response(draftMetadata, { headers: { 'content-type': 'application/xml', 'x-csrf-token': 'form-token' } })
        if (url.pathname.includes('.GetCreateDefaults('))
          return jsonResponse({ Category: 'Service', Region: 'ServiceRegion', Comment: 'ServiceComment', Priority: 7 })
        return jsonResponse({ ID: 15, Code: 'FORM', Name: 'Form draft', IsActiveEntity: false })
      },
    })
    const form = useODataDraftNewAction<{ ID: number, Code: string, Name: string, IsActiveEntity: boolean }>(
      model,
      'Products',
      { Category: 'Office' },
      {
        defaultValues: { Region: 'backend-region' },
        parameterContext: { UserDefaults: { Region: 'DE' } },
      },
    )

    await form.ready
    expect(form.metadata.value?.parameters.map(parameter => parameter.name)).toEqual(['Category', 'Region', 'Comment', 'Priority'])
    expect(form.parameters).toEqual({ Category: 'Office', Region: 'DE', Comment: 'new', Priority: 7 })
    const context = await form.submit()
    expect(context.path).toBe('Products(ID=15,Code=\'FORM\',IsActiveEntity=false)')
    expect(form.context.value).toBe(context)
    expect(form.loading.value).toBe(false)
    expect(JSON.parse(String(requests.find(request => request.init.method === 'POST')?.init.body))).toEqual({ Category: 'Office', Region: 'DE', Comment: 'new', Priority: 7 })
    expect(requests.filter(request => request.url.pathname.includes('.GetCreateDefaults('))).toHaveLength(1)
  })

  it('allows explicit NewAction and key metadata when service CSDL is unavailable', async () => {
    const requests: Array<{ url: URL, init: RequestInit }> = []
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      csrfToken: 'override-token',
      fetch: async (input: RequestInfo | URL, init: RequestInit = {}) => {
        requests.push({ url: new URL(input.toString()), init })
        return jsonResponse({ ID: 12, IsActiveEntity: false }, 200)
      },
    })

    const context = await model.createDraftWithNewAction<{ ID: number, IsActiveEntity: boolean }>(
      'Products',
      { Category: 'Hardware' },
      { newAction: 'CreateProduct', keyProperties: ['ID'], propertyTypes: { ID: 'Edm.Int32' } },
    )

    expect(context.path).toBe('Products(ID=12,IsActiveEntity=false)')
    expect(requests).toHaveLength(1)
    expect(requests[0]?.url.pathname).toBe('/odata/CreateProduct')
    expect(new Headers(requests[0]?.init.headers).get('x-csrf-token')).toBe('override-token')
    expect(JSON.parse(String(requests[0]?.init.body))).toEqual({ Category: 'Hardware' })
  })

  it('allows explicit draft-action overrides when a service does not expose CSDL metadata', async () => {
    const requests: Array<{ url: URL, init: RequestInit }> = []
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      csrfToken: 'draft-token',
      fetch: async (input: RequestInfo | URL, init: RequestInit = {}) => {
        requests.push({ url: new URL(input.toString()), init })
        return jsonResponse({ ID: 5 })
      },
    })

    await model.editDraft('Products(ID=5)', 'Products', { actions: { edit: 'App.Edit' }, preserveChanges: false })
    await expect(model.editDraft('Products', 'Products', { actions: { edit: 'App.Edit' } })).rejects.toThrow('key predicate')

    expect(requests[0]?.url.pathname).toBe('/odata/Products(ID=5,IsActiveEntity=true)/App.Edit')
    expect(requests).toHaveLength(1)
    expect(JSON.parse(String(requests[0]?.init.body))).toEqual({ PreserveChanges: false })
  })

  it('rejects OData continuation links that leave the service origin', async () => {
    const fetcher = vi.fn(async () => jsonResponse({
      'value': [{ ID: 1 }],
      '@odata.nextLink': 'https://attacker.test/odata/Products?$skiptoken=external',
    }))
    const list = useODataList(
      createODataV4Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher }),
      '/Products',
      { pageSize: 1 },
    )
    await list.ready

    await expect(list.loadMore()).rejects.toThrow('must remain within the service origin and root path')
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(list.error.value?.message).toContain('service origin and root path')
  })

  it('binds an OData V4 entity context and refreshes its reactive object', async () => {
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(input.toString())
      expect(url.pathname).toBe('/odata/Products(\'1\')')
      expect(url.searchParams.get('$select')).toBe('ID,Name')
      return jsonResponse({ ID: '1', Name: fetcher.mock.calls.length === 1 ? 'Before' : 'After' })
    })
    const scope = effectScope()
    const context = scope.run(() => useODataContext<{ ID: string, Name: string }>(
      createODataV4Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher }),
      '/Products(\'1\')',
      { $select: ['ID', 'Name'] },
    ))!

    await context.ready
    expect(context.object.value).toEqual({ ID: '1', Name: 'Before' })
    expect(context.context.value?.getProperty('Name')).toBe('Before')
    expect(context.binding.getBoundContext()?.path).toBe('Products(\'1\')')
    await context.refresh()
    expect(context.object.value?.Name).toBe('After')
    expect(fetcher).toHaveBeenCalledTimes(2)
    scope.stop()
  })

  it.each(['2.0', '4.0'] as const)('reactively changes OData V%s context paths and ignores stale replies', async (version) => {
    const requestPaths: string[] = []
    const requests: Array<{ signal?: AbortSignal | null, resolve: (response: Response) => void }> = []
    const fetcher = vi.fn((input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((resolve) => {
      requestPaths.push(new URL(input.toString()).pathname)
      requests.push({ signal: init?.signal, resolve })
    }))
    const responseFor = (id: string, name: string) => jsonResponse(version === '2.0'
      ? { d: { ID: id, Name: name } }
      : { ID: id, Name: name })
    const options = { serviceUrl: 'https://example.test/odata', fetch: fetcher }
    const model = version === '2.0' ? createODataV2Model(options) : createODataV4Model(options)
    const path = shallowRef('/Products(\'1\')')
    const scope = effectScope()
    const context = scope.run(() => useODataContext<{ ID: string, Name: string }>(model, path))!

    try {
      await vi.waitFor(() => expect(requests).toHaveLength(1))
      path.value = '/Products(\'2\')'
      await vi.waitFor(() => expect(requests).toHaveLength(2))

      expect(requests[0]?.signal?.aborted).toBe(true)
      expect(requestPaths).toEqual(['/odata/Products(\'1\')', '/odata/Products(\'2\')'])
      expect(context.binding.getPath()).toBe('/Products(\'2\')')
      requests[1]!.resolve(responseFor('2', 'Second'))
      await vi.waitFor(() => expect(context.object.value?.ID).toBe('2'))

      requests[0]!.resolve(responseFor('1', 'Stale first response'))
      await nextTick()

      expect(context.context.value?.getPath()).toBe('Products(\'2\')')
      expect(context.object.value).toEqual({ ID: '2', Name: 'Second' })
    }
    finally {
      scope.stop()
    }
  })

  it('suspends relative context paths until a parent context is set and follows its changes', async () => {
    const requestPaths: string[] = []
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async (input: RequestInfo | URL) => {
        const path = new URL(input.toString()).pathname
        requestPaths.push(path)
        return jsonResponse({ ID: String(requestPaths.length), Name: `Loaded ${requestPaths.length}` })
      },
    })
    const parentContext = shallowRef<ODataContext | undefined>()
    const scope = effectScope()
    const binding = scope.run(() => useODataContext<{ ID: string, Name: string }>(model, 'Details', {}, parentContext))!

    await binding.ready
    expect(requestPaths).toEqual([])
    expect(binding.context.value).toBeUndefined()

    parentContext.value = new ODataContext('Products(\'1\')', { ID: '1' })
    await vi.waitFor(() => expect(requestPaths).toHaveLength(1))
    await nextTick()
    expect(requestPaths[0]).toBe('/odata/Products(\'1\')/Details')
    expect(binding.context.value?.path).toBe('Products(\'1\')/Details')

    parentContext.value = new ODataContext('Products(\'2\')', { ID: '2' })
    await vi.waitFor(() => expect(requestPaths).toHaveLength(2))
    expect(requestPaths[1]).toBe('/odata/Products(\'2\')/Details')
    expect(binding.object.value?.Name).toBe('Loaded 2')

    scope.stop()
    parentContext.value = new ODataContext('Products(\'3\')', { ID: '3' })
    await nextTick()
    expect(requestPaths).toHaveLength(2)
  })

  it('unwraps an OData V2 entity response in a context binding', async () => {
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async () => jsonResponse({ d: { ID: 'V2', Name: 'Bound product' } }),
    })
    const binding = model.bindContext<{ ID: string, Name: string }>('/Products(\'V2\')')

    await binding.ready
    expect(binding.context.value?.getObject()).toEqual({ ID: 'V2', Name: 'Bound product' })
    expect(binding.loading.value).toBe(false)
    binding.destroy()
  })

  it('requests V2 side effects at the context path and merges selected server values', async () => {
    const requests: Array<{ url: URL, init?: RequestInit }> = []
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(input.toString())
        requests.push({ url, init })
        return requests.length === 1
          ? jsonResponse({ d: { ID: 'V2', Name: 'Bound product', Price: 10, Details: { Local: 'keep' } } })
          : jsonResponse({ d: { Price: 20, Details: { Server: 'updated' } } })
      },
    })
    const binding = model.bindContext<{ ID: string, Name: string, Price: number, Details: Record<string, string> }>('/Products(\'V2\')')
    await binding.ready
    const context = binding.getBoundContext()!

    const affectedBindings = await model.requestSideEffects(context, {
      groupId: '$direct',
      urlParameters: { $select: 'Price,Details' },
    })

    expect(affectedBindings).toEqual([])
    expect(requests).toHaveLength(2)
    expect(requests[1]?.url.pathname).toBe('/odata/Products(\'V2\')')
    expect(requests[1]?.url.searchParams.get('$select')).toBe('Price,Details')
    expect(requests[1]?.init?.method).toBe('GET')
    expect(context.getObject()).toMatchObject({
      Name: 'Bound product',
      Price: 20,
      Details: { Local: 'keep', Server: 'updated' },
    })
    binding.destroy()
  })

  it('refreshes active V2 list bindings for expanded entity sets and returns them', async () => {
    const requests: URL[] = []
    let itemListReads = 0
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async (input: RequestInfo | URL) => {
        const url = new URL(input.toString())
        requests.push(url)
        if (url.pathname.endsWith('/$metadata'))
          return new Response(deepCreateMetadata, { headers: { 'content-type': 'application/xml' } })
        if (url.pathname.endsWith('/Orders(1)')) {
          return requests.filter(request => request.pathname.endsWith('/Orders(1)')).length === 1
            ? jsonResponse({ d: { ID: 1, Name: 'Order', Items: [] } })
            : jsonResponse({ d: { ID: 1, Items: [{ ID: 5, Name: 'Updated item' }] } })
        }
        if (url.pathname.endsWith('/Items')) {
          itemListReads++
          return jsonResponse({ d: { results: [{ ID: 5, Name: `Read ${itemListReads}` }] } })
        }
        throw new Error(`Unexpected OData request URL: ${url}`)
      },
    })
    await model.getMetadata()
    const orderBinding = model.bindContext<{ ID: number, Name: string, Items: Array<{ ID: number, Name: string }> }>('/Orders(1)')
    await orderBinding.ready
    const order = orderBinding.getBoundContext()!
    const items = model.bindList('/Items', { pageSize: 1, countMode: ODataV2CountModes.None })
    await items.requestContexts(0, 1)

    const affectedBindings = await model.requestSideEffects(order, {
      groupId: '$direct',
      urlParameters: { $expand: 'Items' },
    })

    expect(affectedBindings).toEqual([items])
    expect(itemListReads).toBe(2)
    expect(order.getProperty('Items')).toEqual([{ ID: 5, Name: 'Updated item' }])
    expect(items.contexts.value[0]?.getProperty('Name')).toBe('Read 2')
    expect(requests.some(url => url.pathname.endsWith('/Orders(1)') && url.searchParams.get('$expand') === 'Items')).toBe(true)
    items.destroy()
    orderBinding.destroy()
  })

  it.each(['expandedSideEffects', '$auto'])('queues V2 side-effect entity, count, and expanded list reads in one %s batch', async (groupId) => {
    const requests: Array<{ url: URL, init?: RequestInit }> = []
    const batchBodies: string[] = []
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(input.toString())
        requests.push({ url, init })
        if (url.pathname.endsWith('/$metadata'))
          return new Response(deepCreateMetadata, { headers: { 'content-type': 'application/xml', 'x-csrf-token': 'csrf-token' } })
        if (new Headers(init?.headers).get('x-csrf-token') === 'Fetch')
          return new Response(null, { headers: { 'x-csrf-token': 'csrf-token' } })
        if (url.pathname.endsWith('/$batch')) {
          batchBodies.push(String(init?.body ?? ''))
          return readBatchResponse([
            { contentType: 'application/json', body: JSON.stringify({ d: { ID: 1, Items: [{ ID: 5, Name: 'Expanded item' }] } }) },
            { contentType: 'text/plain', body: '2' },
            { contentType: 'application/json', body: JSON.stringify({ d: { results: [{ ID: 5, Name: 'Refreshed list item' }] } }) },
          ])
        }
        if (url.pathname.endsWith('/Orders(1)'))
          return jsonResponse({ d: { ID: 1, Name: 'Order', Items: [] } })
        if (url.pathname.endsWith('/Items/$count'))
          return new Response('1', { headers: { 'content-type': 'text/plain' } })
        if (url.pathname.endsWith('/Items'))
          return jsonResponse({ d: { results: [{ ID: 5, Name: 'Initial list item' }], __count: '1' } })
        throw new Error(`Unexpected OData request URL: ${url}`)
      },
    })
    if (groupId !== '$auto')
      model.setDeferredGroups([groupId])
    await model.getMetadata()
    const orderBinding = model.bindContext<{ ID: number, Name: string, Items: Array<{ ID: number, Name: string }> }>('/Orders(1)')
    await orderBinding.ready
    const order = orderBinding.getBoundContext()!
    const items = model.bindList('/Items', { pageSize: 1 })
    await items.requestContexts(0, 1)

    const sideEffects = model.requestSideEffects(order, {
      groupId,
      urlParameters: { $expand: 'Items' },
    })
    if (groupId !== '$auto') {
      await vi.waitFor(() => expect(model.hasPendingChanges(groupId)).toBe(true))
      expect(batchBodies).toHaveLength(0)
      await model.submitBatch(groupId)
    }
    const affectedBindings = await sideEffects

    expect(affectedBindings).toEqual([items])
    expect(batchBodies).toHaveLength(1)
    expect(batchBodies[0]).toContain('GET Orders(1)?%24expand=Items HTTP/1.1')
    expect(batchBodies[0]).toContain('GET Items/$count HTTP/1.1')
    expect(batchBodies[0]).toContain('GET Items?%24skip=0&%24top=1&%24format=json HTTP/1.1')
    expect(requests.filter(({ url }) => url.pathname.endsWith('/$batch'))).toHaveLength(1)
    expect(items.length.value).toBe(2)
    expect(order.getProperty('Items')).toEqual([{ ID: 5, Name: 'Expanded item' }])
    expect(items.contexts.value[0]?.getProperty('Name')).toBe('Refreshed list item')
    items.destroy()
    orderBinding.destroy()
  })

  it('rejects unsupported V2 side-effect parameters and transient contexts', async () => {
    const model = createODataV2Model({ serviceUrl: 'https://example.test/odata', fetch: vi.fn() })
    const context = new ODataContext('Products(1)', { ID: 1 })
    const transient = model.createEntry('/Products', { properties: { ID: 2 } })

    await expect(model.requestSideEffects(context, { unsupported: true } as never)).rejects.toThrow('Parameter \'unsupported\' is not supported')
    await expect(model.requestSideEffects(transient)).rejects.toThrow('persisted, addressable entity context')
  })

  it('aborts an in-flight context read when its Vue effect scope is disposed', async () => {
    let requestSignal: AbortSignal | undefined
    const fetcher = vi.fn((_input: RequestInfo | URL, init: RequestInit = {}) => {
      requestSignal = init.signal ?? undefined
      return new Promise<Response>((_resolve, reject) => {
        requestSignal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
      })
    })
    const scope = effectScope()
    const context = scope.run(() => useODataContext(
      createODataV4Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher }),
      '/Products(\'1\')',
    ))!

    expect(requestSignal?.aborted).toBe(false)
    scope.stop()
    await context.ready

    expect(requestSignal?.aborted).toBe(true)
    expect(context.context.value).toBeUndefined()
    expect(context.loading.value).toBe(false)
  })

  it('aborts an in-flight list read on Vue scope disposal and ignores its late response', async () => {
    let resolveResponse!: (response: Response) => void
    let requestSignal: AbortSignal | undefined
    const fetcher = vi.fn((_input: RequestInfo | URL, init: RequestInit = {}) => {
      requestSignal = init.signal ?? undefined
      return new Promise<Response>((resolve) => {
        resolveResponse = resolve
      })
    })
    const scope = effectScope()
    const list = scope.run(() => useODataList<{ ID: number, Name: string }>(
      createODataV4Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher }),
      '/Products',
      { pageSize: 1 },
    ))!

    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(requestSignal?.aborted).toBe(false)
    expect(list.loading.value).toBe(true)
    scope.stop()

    expect(requestSignal?.aborted).toBe(true)
    expect(list.loading.value).toBe(false)
    resolveResponse(jsonResponse({ 'value': [{ ID: 1, Name: 'Stale after disposal' }], '@odata.count': 1 }))
    await list.ready

    expect(list.rows.value).toEqual([])
    expect(list.totalCount.value).toBeUndefined()
    expect(list.error.value).toBeUndefined()
    expect(list.loading.value).toBe(false)
  })

  it('ignores a late list response after query parameters change', async () => {
    const requests: Array<{ signal?: AbortSignal, resolve: (response: Response) => void }> = []
    const fetcher = vi.fn((_input: RequestInfo | URL, init: RequestInit = {}) => new Promise<Response>((resolve) => {
      requests.push({ signal: init.signal ?? undefined, resolve })
    }))
    const binding = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      fetch: fetcher,
    }).bindList<{ ID: number, Name: string }>('/Products', { pageSize: 1 })

    const staleRead = binding.requestContexts(0, 1)
    await vi.waitFor(() => expect(requests).toHaveLength(1))
    const currentRead = binding.changeParameters({ $filter: 'Name eq \'Current\'' })
    await vi.waitFor(() => expect(requests).toHaveLength(2))

    expect(requests[0]?.signal?.aborted).toBe(true)
    expect(new URL(String(fetcher.mock.calls[1]?.[0])).searchParams.get('$filter')).toBe('(Name eq \'Current\')')

    requests[1]!.resolve(jsonResponse({ 'value': [{ ID: 2, Name: 'Current' }], '@odata.count': 1 }))
    await currentRead
    expect(binding.contexts.value[0]?.getObject()).toEqual({ ID: 2, Name: 'Current' })

    requests[0]!.resolve(jsonResponse({ 'value': [{ ID: 1, Name: 'Stale' }], '@odata.count': 1 }))
    await staleRead
    expect(binding.contexts.value[0]?.getObject()).toEqual({ ID: 2, Name: 'Current' })
    expect(binding.error.value).toBeUndefined()
    binding.destroy()
  })

  it('ignores a late V2 list response after query parameters change', async () => {
    const requests: Array<{ signal?: AbortSignal, resolve: (response: Response) => void }> = []
    const fetcher = vi.fn((_input: RequestInfo | URL, init: RequestInit = {}) => new Promise<Response>((resolve) => {
      requests.push({ signal: init.signal ?? undefined, resolve })
    }))
    const binding = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      fetch: fetcher,
    }).bindList<{ ID: number, Name: string }>('/Products', { pageSize: 1, countMode: ODataV2CountModes.None })

    const staleRead = binding.requestContexts(0, 1)
    await vi.waitFor(() => expect(requests).toHaveLength(1))
    const currentRead = binding.changeParameters({ $filter: 'Name eq \'Current\'' })
    await vi.waitFor(() => expect(requests).toHaveLength(2))

    expect(requests[0]?.signal?.aborted).toBe(true)
    expect(new URL(String(fetcher.mock.calls[1]?.[0])).searchParams.get('$filter')).toBe('(Name eq \'Current\')')

    requests[1]!.resolve(jsonResponse({ d: { results: [{ ID: 2, Name: 'Current' }], __count: '1' } }))
    await currentRead
    expect(binding.contexts.value[0]?.getObject()).toEqual({ ID: 2, Name: 'Current' })

    requests[0]!.resolve(jsonResponse({ d: { results: [{ ID: 1, Name: 'Stale' }], __count: '1' } }))
    await staleRead
    expect(binding.contexts.value[0]?.getObject()).toEqual({ ID: 2, Name: 'Current' })
    expect(binding.error.value).toBeUndefined()
    binding.destroy()
  })

  it('binds a nested property to its V4 entity identity and auto-submits it in a batch', async () => {
    const requests: Array<{ url: URL, init: RequestInit }> = []
    const fetcher = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(input.toString())
      requests.push({ url, init })
      return init.method === 'GET'
        ? jsonResponse({ 'value': [{ '@odata.id': 'Products(\'1\')', 'ID': '1', 'Profile': { Name: 'Before' } }], '@odata.count': 1 })
        : batchResponse()
    })
    const model = createODataV4Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher, csrfToken: 'property-token' })
    const list = useODataList(model, '/Products', { pageSize: 1 })
    await list.ready
    const context = list.contexts.value[0]!
    const scope = effectScope()
    const property = scope.run(() => useODataProperty(model, context, 'Profile/Name', { etag: 'W/"3"' }))!

    expect(context.path).toBe('/Products(\'1\')')
    expect(context.isAddressable).toBe(true)
    expect(property.value.value).toBe('Before')
    await property.setValue('After')

    expect(property.value.value).toBe('After')
    const update = requests.find(request => request.url.pathname.endsWith('/$batch'))!
    expect(update.init.method).toBe('POST')
    expect(String(update.init.body)).toContain('PATCH Products(\'1\') HTTP/1.1')
    expect(String(update.init.body)).toContain(JSON.stringify({ Profile: { Name: 'After' } }))
    expect(String(update.init.body)).toContain('if-match: W/"3"')
    scope.stop()
    list.binding.destroy()
  })

  it('reverts an optimistic V2 property edit when the server rejects it', async () => {
    const requests: Array<{ url: URL, init: RequestInit }> = []
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      csrfToken: 'property-token',
      fetch: async (input: RequestInfo | URL, init: RequestInit = {}) => {
        requests.push({ url: new URL(input.toString()), init })
        return batchResponse(400, 'Bad Request', JSON.stringify({ error: { message: { value: 'Update rejected' } } }))
      },
    })
    const context = new ODataContext('Products(\'V2\')', { ID: 'V2', Name: 'Original' })
    const property = model.bindProperty<string>('Name', context)
    const update = property.setValue('Rejected')

    expect(property.value.value).toBe('Rejected')
    expect(model.hasPendingChanges()).toBe(true)
    await model.submitChanges()
    await expect(update).rejects.toThrow('Update rejected')
    expect(property.value.value).toBe('Original')
    expect(property.error.value?.message).toBe('Update rejected')
    expect(requests[0]?.url.pathname).toBe('/odata/$batch')
    expect(requests[0]?.init.method).toBe('POST')
    expect(String(requests[0]?.init.body)).toContain('MERGE Products(\'V2\') HTTP/1.1')
    expect(model.hasPendingChanges()).toBe(false)
    property.destroy()
  })

  it('keeps V4 application-group writes pending until submitBatch', async () => {
    const requestBodies: string[] = []
    const fetcher = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      if (new URL(input.toString()).pathname.endsWith('/$metadata'))
        return new Response(v4MetaModelMetadata, { headers: { 'content-type': 'application/xml' } })
      requestBodies.push(String(init.body))
      return batchResponse()
    })
    const model = createODataV4Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher, csrfToken: 'token' })
    const context = new ODataContext('Products(\'app\')', { ID: 'app', Name: 'Before' })
    const property = model.bindProperty<string>('Name', context, { groupId: 'productEdits' })
    const update = property.setValue('After')

    expect(property.value.value).toBe('After')
    expect(model.hasPendingChanges('productEdits')).toBe(true)
    expect(requestBodies).toHaveLength(0)
    await property.flush()
    await update

    expect(requestBodies).toHaveLength(1)
    expect(requestBodies[0]).toContain('PATCH Products(\'app\') HTTP/1.1')
    expect(model.hasPendingChanges()).toBe(false)
    property.destroy()
  })

  it('routes V2 property updates by entity type and serializes configured change sets', async () => {
    const requests: Array<{ url: URL, init: RequestInit }> = []
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      csrfToken: 'change-groups-token',
      fetch: async (input: RequestInfo | URL, init: RequestInit = {}) => {
        requests.push({ url: new URL(input.toString()), init })
        return multiChangeSetBatchResponse([2, 1, 1, 1])
      },
    })
    model.setChangeGroups({
      'Example.Product': { groupId: 'edits', changeSetId: 'products' },
      'Example.Customer': { groupId: 'edits', changeSetId: 'customers' },
      'Example.Audit': { groupId: 'edits', single: true },
      '*': { groupId: 'fallback' },
    })
    model.setDeferredGroups(['edits', 'fallback'])
    const fallbackContext = new ODataContext('Products(\'unknown\')', { Name: 'Before', __metadata: { type: 'Example.Unmapped' } })
    const fallbackProperty = model.bindProperty<string>('Name', fallbackContext)
    const fallbackWrite = fallbackProperty.setValue('Queued in fallback')
    expect(model.hasPendingChanges('fallback')).toBe(true)
    await model.resetChanges('fallback')
    await expect(fallbackWrite).rejects.toThrow('Pending OData changes in group "fallback" were reset.')
    fallbackProperty.destroy()

    const createProperty = (path: string, type: string) => {
      const context = new ODataContext(path, { Name: 'Before', __metadata: { type } })
      return model.bindProperty<string>('Name', context)
    }
    const properties = [
      createProperty('Products(\'1\')', 'Example.Product'),
      createProperty('Products(\'2\')', 'Example.Product'),
      createProperty('Customers(\'3\')', 'Example.Customer'),
      createProperty('Audits(\'4\')', 'Example.Audit'),
      createProperty('Audits(\'5\')', 'Example.Audit'),
    ]
    const writes = properties.map((property, index) => property.setValue(`After ${index + 1}`))

    expect(model.getChangeGroups()['Example.Product']).toEqual({ groupId: 'edits', changeSetId: 'products' })
    expect(model.hasPendingChanges('edits')).toBe(true)
    expect(model.hasPendingChanges('fallback')).toBe(false)
    expect(requests).toHaveLength(0)

    await model.submitChanges()
    await Promise.all(writes)

    expect(requests).toHaveLength(1)
    expect(requests[0]?.url.pathname).toBe('/odata/$batch')
    const body = String(requests[0]?.init.body)
    expect(body.match(/Content-Type: multipart\/mixed; boundary=changeset_/g)).toHaveLength(4)
    expect(body).toContain('MERGE Products(\'1\') HTTP/1.1')
    expect(body).toContain('MERGE Products(\'2\') HTTP/1.1')
    expect(body).toContain('MERGE Customers(\'3\') HTTP/1.1')
    expect(body).toContain('MERGE Audits(\'4\') HTTP/1.1')
    expect(body).toContain('MERGE Audits(\'5\') HTTP/1.1')
    expect(model.hasPendingChanges()).toBe(false)
    properties.forEach(property => property.destroy())
  })

  it('maps deprecated V2 change batch group aliases to the SAP change-group API', async () => {
    const requests: Array<{ url: URL, body?: string }> = []
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      csrfToken: 'legacy-change-groups-token',
      fetch: async (input, init = {}) => {
        requests.push({
          url: new URL(input.toString()),
          body: typeof init.body === 'string' ? init.body : undefined,
        })
        return batchResponse()
      },
    })
    model.setDeferredGroups(['legacyEdits'])
    const legacyGroups = {
      'Example.Product': { batchGroupId: 'legacyEdits', changeSetId: 'legacyProducts' },
      '*': { batchGroupId: 'legacyFallback' },
    }

    model.setChangeBatchGroups(legacyGroups)

    expect(legacyGroups['Example.Product']).toEqual({
      batchGroupId: 'legacyEdits',
      groupId: 'legacyEdits',
      changeSetId: 'legacyProducts',
    })
    expect(model.getChangeBatchGroups()).toBe(model.getChangeGroups())
    expect(model.getChangeBatchGroups()['Example.Product']).toBe(legacyGroups['Example.Product'])

    const context = new ODataContext('Products(\'legacy\')', {
      Name: 'Before',
      __metadata: { type: 'Example.Product' },
    })
    const property = model.bindProperty<string>('Name', context)
    const write = property.setValue('After')
    expect(model.hasPendingChanges('legacyEdits')).toBe(true)
    await model.submitChanges({ groupId: 'legacyEdits' })
    await write

    expect(requests).toHaveLength(1)
    expect(requests[0]?.url.pathname).toBe('/odata/$batch')
    expect(requests[0]?.body).toContain('MERGE Products(\'legacy\') HTTP/1.1')
    expect(model.getChangeGroups()['*'].groupId).toBe('legacyFallback')
    property.destroy()
  })

  it('creates V2 createEntry contexts through deferred groups and observes persistence', async () => {
    const requests: Array<{ url: URL, init: RequestInit }> = []
    const success = vi.fn()
    const error = vi.fn()
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      csrfToken: 'v2-create-token',
      fetch: async (input: RequestInfo | URL, init: RequestInit = {}) => {
        requests.push({ url: new URL(input.toString()), init })
        return batchResponse(201, 'Created', JSON.stringify({
          d: { ID: 17, Name: 'Created by V2', __metadata: { uri: 'Products(17)', type: 'Demo.Product' } },
        }))
      },
    })
    model.setDeferredGroups(['newProducts'])
    const context = model.createEntry<{ ID: number, Name: string }>('/Products/', {
      properties: ['ID', 'Name'],
      groupId: 'newProducts',
      changeSetId: 'new-product',
      headers: { 'X-Create-Source': 'vue' },
      urlParameters: { $format: 'json' },
      success,
      error,
    })
    const created = context.created()

    expect(context.isTransient()).toBe(true)
    expect(context.getObject()).toEqual({ ID: undefined, Name: undefined })
    expect(model.hasPendingChanges('newProducts')).toBe(true)
    expect(requests).toHaveLength(0)
    expect(success).not.toHaveBeenCalled()
    expect(error).not.toHaveBeenCalled()
    context.setProperty('ID', 17)
    context.setProperty('Name', 'Edited before submit')

    await model.submitChanges({ groupId: 'newProducts' })
    await created

    expect(context.isTransient()).toBe(false)
    expect(context.path).toBe('/Products(17)')
    expect(context.getObject()).toMatchObject({ ID: 17, Name: 'Created by V2' })
    expect(requests).toHaveLength(1)
    expect(requests[0]?.url.pathname).toBe('/odata/$batch')
    const batch = String(requests[0]?.init.body)
    expect(batch).toContain('POST Products?')
    expect(batch).toContain('format=json HTTP/1.1')
    expect(batch).toMatch(/x-create-source: vue/i)
    expect(batch).toContain('"ID":17')
    expect(batch).toContain('"Name":"Edited before submit"')
    expect(success).toHaveBeenCalledOnce()
    expect(success).toHaveBeenCalledWith(expect.objectContaining({ ID: 17, Name: 'Created by V2' }), expect.objectContaining({ status: 201 }))
    expect(error).not.toHaveBeenCalled()
    expect(model.hasPendingChanges('newProducts')).toBe(false)

    model.deleteCreatedEntry(context)
    expect(requests).toHaveLength(1)
  })

  it('fetches V2 createEntry expand through a Content-ID GET and merges it into the created context', async () => {
    const requests: Array<{ url: URL, init: RequestInit }> = []
    const success = vi.fn()
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      headers: { 'X-Model-Header': 'shared' },
      csrfToken: 'expand-create-token',
      fetch: async (input: RequestInfo | URL, init: RequestInit = {}) => {
        requests.push({ url: new URL(input.toString()), init })
        return createEntryExpandBatchResponse({
          postPayload: { ID: 4, Name: 'Created from POST', __metadata: { uri: 'Products(4)' } },
          expandPayload: { ToItems: [{ ID: 41 }], ToCustomer: { ID: 9 } },
        })
      },
    })
    model.setDeferredGroups(['expandedProducts'])
    const context = model.createEntry<{ ID: number, Name: string, ToItems: Array<{ ID: number }>, ToCustomer: { ID: number } }>('/Products', {
      properties: { Name: 'Initial value' },
      groupId: 'expandedProducts',
      expand: 'ToItems,ToCustomer',
      headers: { 'X-Create-Source': 'vue' },
      success,
    })
    const created = context.created()
    context.setProperty('Name', 'Edited before submit')

    await model.submitChanges({ groupId: 'expandedProducts' })
    await created

    expect(context.getObject()).toMatchObject({
      ID: 4,
      Name: 'Created from POST',
      ToItems: [{ ID: 41 }],
      ToCustomer: { ID: 9 },
    })
    expect(requests).toHaveLength(1)
    const batch = String(requests[0]?.init.body)
    expect(batch).toContain('POST Products HTTP/1.1')
    expect(batch.match(/content-id: 1/gi)).toHaveLength(2)
    expect(decodeURIComponent(batch)).toContain('GET $1?$expand=ToItems,ToCustomer&$select=ToItems,ToCustomer HTTP/1.1')
    expect(batch.indexOf('GET $1?')).toBeGreaterThan(batch.lastIndexOf('--changeset_'))
    expect(batch.match(/x-create-source: vue/gi)).toHaveLength(1)
    const getRequest = batch.slice(batch.indexOf('GET $1?'))
    expect(getRequest).toMatch(/x-model-header: shared/i)
    expect(getRequest).not.toMatch(/x-create-source/i)
    expect(success).toHaveBeenCalledOnce()
    expect(success.mock.calls[0]?.[0]).toMatchObject({ ToItems: [{ ID: 41 }], ToCustomer: { ID: 9 } })
    expect(success.mock.calls[0]?.[1]).toMatchObject({ status: 201 })
    expect(success.mock.calls[0]?.[1]).not.toHaveProperty('expandAfterCreateFailed')
  })

  it('keeps successful V2 creation successful when its expand GET fails', async () => {
    const success = vi.fn()
    const error = vi.fn()
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      csrfToken: 'expand-failure-token',
      fetch: async () => createEntryExpandBatchResponse({
        postPayload: { ID: 5, Name: 'Persisted', __metadata: { uri: 'Products(5)' } },
        expandStatus: 500,
        expandPayload: { error: { message: { value: 'Navigation read failed' } } },
      }),
    })
    model.setDeferredGroups(['failedExpansion'])
    const context = model.createEntry<{ ID: number, Name: string }>('/Products', {
      properties: { Name: 'New product' },
      groupId: 'failedExpansion',
      expand: 'ToItems',
      success,
      error,
    })
    const created = context.created()

    await model.submitChanges({ groupId: 'failedExpansion' })
    await expect(created).resolves.toBeUndefined()

    expect(context.isTransient()).toBe(false)
    expect(context.getObject()).toMatchObject({ ID: 5, Name: 'Persisted' })
    expect(success).toHaveBeenCalledOnce()
    expect(success.mock.calls[0]?.[1]).toHaveProperty('expandAfterCreateFailed', true)
    expect(error).not.toHaveBeenCalled()
    expect(model.messages.value.some(message => message.message === 'Navigation read failed')).toBe(true)
  })

  it('rejects V2 createEntry expand when the request group bypasses batching', () => {
    const fetcher = vi.fn()
    const model = createODataV2Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher })
    const directModel = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      updateGroupId: '$direct',
      fetch: fetcher,
    })

    expect(() => model.createEntry('/Products', { expand: 'ToItems', groupId: '$direct' })).toThrow('only supported if batch mode is used')
    expect(() => directModel.createEntry('/Products', { expand: 'ToItems', created: vi.fn() })).toThrow('only supported if batch mode is used')
    expect(fetcher).not.toHaveBeenCalled()
    expect(model.hasPendingChanges()).toBe(false)
  })

  it('waits for metadata before invoking the SAP V2 createEntry created callback', async () => {
    const requests: Array<{ url: URL, init: RequestInit }> = []
    let resolveMetadata!: (response: Response) => void
    const metadataResponse = new Promise<Response>((resolve) => {
      resolveMetadata = resolve
    })
    let resolveCallback!: (context: ODataContext<{ ID: number, Name: string }>) => void
    const callbackContext = new Promise<ODataContext<{ ID: number, Name: string }>>((resolve) => {
      resolveCallback = resolve
    })
    const created = vi.fn((context: ODataContext<{ ID: number, Name: string }>) => resolveCallback(context))
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      csrfToken: 'created-callback-token',
      fetch: async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const url = new URL(input.toString())
        requests.push({ url, init })
        if (url.pathname.endsWith('/$metadata'))
          return metadataResponse
        return batchResponse(201, 'Created', JSON.stringify({
          d: { ID: 22, Name: 'Created after metadata', __metadata: { uri: 'Products(22)', type: 'Demo.Product' } },
        }))
      },
    })
    model.setDeferredGroups(['metadataProducts'])
    const result = model.createEntry<{ ID: number, Name: string }>('/Products', {
      properties: { Name: 'Initial product' },
      groupId: 'metadataProducts',
      created,
    })

    expect(result).toBeUndefined()
    expect(created).not.toHaveBeenCalled()
    expect(requests.map(request => request.url.pathname)).toEqual(['/odata/$metadata'])

    resolveMetadata(new Response('<edmx:Edmx/>', {
      headers: { 'content-type': 'application/xml', 'x-csrf-token': 'created-callback-token' },
    }))
    const context = await callbackContext
    const persisted = context.created()
    expect(created).toHaveBeenCalledOnce()
    expect(context.isTransient()).toBe(true)
    expect(context.getProperty('Name')).toBe('Initial product')
    expect(model.hasPendingChanges('metadataProducts')).toBe(true)

    await model.submitChanges({ groupId: 'metadataProducts' })
    await persisted

    expect(context.getObject()).toMatchObject({ ID: 22, Name: 'Created after metadata' })
    expect(requests.map(request => request.url.pathname)).toEqual(['/odata/$metadata', '/odata/$batch'])
  })

  it('resolves relative V2 createEntry paths against an addressable context and ignores context for absolute paths', async () => {
    const batches: string[] = []
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      csrfToken: 'relative-create-token',
      fetch: async (_input: RequestInfo | URL, init: RequestInit = {}) => {
        const batch = String(init.body)
        batches.push(batch)
        const relativeCreate = batch.includes('POST Orders(42)/Items HTTP/1.1')
        return batchResponse(201, 'Created', JSON.stringify({
          d: {
            ID: relativeCreate ? 7 : 8,
            Name: relativeCreate ? 'Child item' : 'Root product',
            __metadata: {
              uri: relativeCreate ? 'Orders(42)/Items(7)' : 'Products(8)',
              type: relativeCreate ? 'Demo.Item' : 'Demo.Product',
            },
          },
        }))
      },
    })
    const parent = new ODataContext('/Orders(42)', { ID: 42 })
    const relative = model.createEntry<{ ID: number, Name: string }>('Items', {
      context: parent,
      properties: { Name: 'Child item' },
      groupId: 'relativeItems',
    })
    const relativeCreated = relative.created()

    await model.submitChanges({ groupId: 'relativeItems' })
    await relativeCreated

    const absolute = model.createEntry<{ ID: number, Name: string }>('/Products', {
      context: parent,
      properties: { Name: 'Root product' },
      groupId: 'absoluteProducts',
    })
    const absoluteCreated = absolute.created()
    await model.submitChanges({ groupId: 'absoluteProducts' })
    await absoluteCreated

    expect(batches).toHaveLength(2)
    expect(batches[0]).toContain('POST Orders(42)/Items HTTP/1.1')
    expect(batches[1]).toContain('POST Products HTTP/1.1')
    expect(absolute.path).toBe('/Products(8)')
  })

  it('deep-creates V2 collection navigation entries in the transient root POST', async () => {
    const batches: string[] = []
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      csrfToken: 'deep-create-token',
      fetch: async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const url = new URL(input.toString())
        if (url.pathname.endsWith('/$metadata'))
          return new Response(deepCreateMetadata, { headers: { 'content-type': 'application/xml' } })
        batches.push(String(init.body))
        return batchResponse(201, 'Created', JSON.stringify({
          d: {
            ID: 8,
            Name: 'Server order',
            Items: [{ ID: 71, Name: 'Server child' }],
            __metadata: { uri: 'Orders(8)', type: 'Demo.Order' },
          },
        }))
      },
    })
    await model.getMetadata()

    const parent = model.createEntry<{ ID?: number, Name: string, Items?: Array<{ ID?: number, Name: string }> }>('/Orders', {
      properties: { Name: 'Local order' },
      groupId: 'deepOrders',
    })
    const child = model.createEntry<{ ID?: number, Name: string }>('Items', {
      context: parent,
      properties: { Name: 'Local child' },
    })
    child.setProperty('Name', 'Edited child')
    const parentCreated = parent.created()
    const childCreated = child.created()

    expect(parent.getProperty('Items')).toEqual([{ Name: 'Edited child' }])
    expect(child.isTransient()).toBe(true)
    expect(model.hasPendingChanges('deepOrders')).toBe(true)
    await model.submitChanges({ groupId: 'deepOrders' })
    await Promise.all([parentCreated, childCreated])

    expect(batches).toHaveLength(1)
    expect(batches[0]).toContain('POST Orders HTTP/1.1')
    expect(batches[0]).toContain('"Items":[{"Name":"Edited child"}]')
    expect(batches[0]).not.toContain('POST Items')
    expect(parent.getProperty('Items')).toEqual([{ ID: 71, Name: 'Server child' }])
    expect(child.getObject()).toMatchObject({ ID: 71, Name: 'Server child' })
    expect(child.getPath()).toBe('Items(ID=71)')
    expect(child.isTransient()).toBe(false)
    expect(child.isAddressable).toBe(true)
    expect(model.hasPendingChanges('deepOrders')).toBe(false)
  })

  it('retains submitted V2 deep-create children when the POST response returns an empty navigation collection', async () => {
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      csrfToken: 'deep-create-empty-response-token',
      fetch: async (input: RequestInfo | URL) => {
        const url = new URL(input.toString())
        if (url.pathname.endsWith('/$metadata'))
          return new Response(deepCreateMetadata, { headers: { 'content-type': 'application/xml' } })
        return batchResponse(201, 'Created', JSON.stringify({ d: {
          ID: 10,
          Items: [],
          __metadata: { uri: 'Orders(10)', type: 'Demo.Order' },
        } }))
      },
    })
    await model.getMetadata()

    const parent = model.createEntry<{ ID?: number, Items?: Array<{ ID?: number, Name: string }> }>('/Orders', {
      properties: { Items: [{ ID: 4, Name: 'Existing submitted item' }] },
      groupId: 'emptyDeepCreateResponse',
    })
    const firstChild = model.createEntry<{ ID?: number, Name: string }>('Items', {
      context: parent,
      properties: { Name: 'First submitted child' },
    })
    const secondChild = model.createEntry<{ ID?: number, Name: string }>('Items', {
      context: parent,
      properties: { Name: 'Second submitted child' },
    })
    const created = [parent.created(), firstChild.created(), secondChild.created()]

    await model.submitChanges({ groupId: 'emptyDeepCreateResponse' })
    await Promise.all(created)

    expect(parent.getProperty('Items')).toEqual([
      { ID: 4, Name: 'Existing submitted item' },
      { Name: 'First submitted child' },
      { Name: 'Second submitted child' },
    ])
    expect(firstChild.isTransient()).toBe(false)
    expect(secondChild.isTransient()).toBe(false)
  })

  it('checks SAP V2 deep-create navigation cardinality, metadata, and parameter preconditions', async () => {
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(input.toString())
      return url.pathname.endsWith('/$metadata')
        ? new Response(deepCreateMetadata, { headers: { 'content-type': 'application/xml' } })
        : batchResponse()
    })
    const model = createODataV2Model({ serviceUrl: 'https://example.test/odata', csrfToken: 'deep-validation-token', fetch: fetcher })
    await model.getMetadata()
    const parent = model.createEntry('/Orders', { properties: { Name: 'Pending' }, groupId: 'validation' })

    expect(() => model.createEntry('Unknown', { context: parent })).toThrow(/path 'Unknown' is not a navigation property of 'Demo.Order'/)
    expect(() => model.createEntry('Customer', { context: parent })).toThrow(/deep create on navigation property 'Customer' with single cardinality is not supported/)
    expect(() => model.createEntry('Items', { context: parent, groupId: 'another-group' })).toThrow('deep create, unsupported parameter: groupId')
    expect(fetcher).toHaveBeenCalledTimes(1)

    const inactiveParent = model.createEntry('/Orders', { properties: { Name: 'Inactive' }, groupId: 'inactive', inactive: true })
    expect(() => model.createEntry('Items', { context: inactiveParent })).toThrow('deep create, context must not be inactive')
    expect(fetcher).toHaveBeenCalledTimes(1)

    const unloadedFetch = vi.fn()
    const unloadedModel = createODataV2Model({ serviceUrl: 'https://example.test/odata', fetch: unloadedFetch })
    const unloadedParent = unloadedModel.createEntry('/Orders', { groupId: 'unloadedMetadata' })
    expect(() => unloadedModel.createEntry('Items', { context: unloadedParent })).toThrow('requires loaded service metadata')
    expect(unloadedFetch).not.toHaveBeenCalled()
  })

  it('removes a cancelled V2 deep-create child from its parent collection before submit', async () => {
    let batch = ''
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      csrfToken: 'cancel-deep-create-token',
      fetch: async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const url = new URL(input.toString())
        if (url.pathname.endsWith('/$metadata'))
          return new Response(deepCreateMetadata, { headers: { 'content-type': 'application/xml' } })
        batch = String(init.body)
        return batchResponse(201, 'Created', JSON.stringify({ d: {
          ID: 9,
          Items: [{ ID: 72, Name: 'Kept child' }],
          __metadata: { uri: 'Orders(9)', type: 'Demo.Order' },
        } }))
      },
    })
    await model.getMetadata()
    const parent = model.createEntry<{ ID?: number, Items?: Array<{ ID?: number, Name: string }> }>('/Orders', { groupId: 'cancelDeepChild' })
    const cancelled = model.createEntry<{ ID?: number, Name: string }>('Items', { context: parent, properties: { Name: 'Remove me' } })
    const kept = model.createEntry<{ ID?: number, Name: string }>('Items', { context: parent, properties: { Name: 'Kept child' } })
    const cancelledCreated = cancelled.created()
    const parentCreated = parent.created()
    const keptCreated = kept.created()

    await cancelled.delete()
    await expect(cancelledCreated).rejects.toMatchObject({ name: 'AbortError' })
    expect(parent.getProperty('Items')).toEqual([{ Name: 'Kept child' }])
    await model.submitChanges({ groupId: 'cancelDeepChild' })
    await Promise.all([parentCreated, keptCreated])

    expect(batch).toContain('"Items":[{"Name":"Kept child"}]')
    expect(batch).not.toContain('Remove me')
    expect(kept.getPath()).toBe('Items(ID=72)')
  })

  it('reports V2 createEntry metadata failures through the existing error callback', async () => {
    const created = vi.fn()
    const error = vi.fn()
    let resolveError!: (value: Error) => void
    const reportedError = new Promise<Error>((resolve) => {
      resolveError = resolve
    })
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async () => new Response('Metadata unavailable', { status: 503, statusText: 'Service Unavailable' }),
    })
    const result = model.createEntry('/Products', {
      properties: { Name: 'Not created' },
      created,
      error: (failure) => {
        error(failure)
        resolveError(failure)
      },
    })

    expect(result).toBeUndefined()
    const failure = await reportedError
    expect(failure).toMatchObject({ name: 'ODataRequestError', status: 503, statusText: 'Service Unavailable' })
    expect(created).not.toHaveBeenCalled()
    expect(error).toHaveBeenCalledOnce()
    expect(error).toHaveBeenCalledWith(failure)
    expect(model.hasPendingChanges()).toBe(false)
  })

  it('calls V2 createEntry error on a failed batch attempt and success after retry', async () => {
    const batches: string[] = []
    const success = vi.fn()
    const error = vi.fn()
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      csrfToken: 'create-callback-token',
      fetch: async (_input: RequestInfo | URL, init: RequestInit = {}) => {
        batches.push(String(init.body))
        return batches.length === 1
          ? batchResponse(400, 'Bad Request', JSON.stringify({ error: { message: { value: 'Name is required' } } }))
          : batchResponse(201, 'Created', JSON.stringify({
              d: { ID: 20, Name: 'Valid product', __metadata: { uri: 'Products(20)', type: 'Demo.Product' } },
            }))
      },
    })
    model.setDeferredGroups(['callbackProducts'])
    const context = model.createEntry<{ ID?: number, Name: string }>('/Products', {
      properties: { Name: '' },
      groupId: 'callbackProducts',
      success,
      error,
    })
    const created = context.created()
    const handled = created.catch(() => undefined)

    await model.submitChanges({ groupId: 'callbackProducts' })
    await Promise.resolve()
    expect(error).toHaveBeenCalledOnce()
    expect(error.mock.calls[0]?.[0]).toMatchObject({ status: 400, message: expect.stringContaining('Name is required') })
    expect(context.isTransient()).toBe(true)
    expect(success).not.toHaveBeenCalled()

    context.setProperty('Name', 'Valid product')
    await model.submitChanges({ groupId: 'callbackProducts' })
    await created
    await handled

    expect(success).toHaveBeenCalledOnce()
    expect(success).toHaveBeenCalledWith(expect.objectContaining({ ID: 20, Name: 'Valid product' }), expect.objectContaining({ status: 201 }))
    expect(error).toHaveBeenCalledOnce()
    expect(batches).toHaveLength(2)
  })

  it('cancels an unsent V2 createEntry without sending a request', async () => {
    const fetcher = vi.fn(async () => batchResponse())
    const model = createODataV2Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher, csrfToken: 'token' })
    const context = model.createEntry('/Products', { properties: { Name: 'Cancel me' } })
    const created = expect(context.created()).rejects.toMatchObject({ name: 'AbortError' })

    model.deleteCreatedEntry(context)
    await created

    expect(context.isTransient()).toBeUndefined()
    expect(model.hasPendingChanges('changes')).toBe(false)
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('keeps an inactive V2 createEntry local until a property binding changes a value', async () => {
    const requests: Array<{ url: URL, init: RequestInit }> = []
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      csrfToken: 'inactive-create-token',
      fetch: async (input: RequestInfo | URL, init: RequestInit = {}) => {
        requests.push({ url: new URL(input.toString()), init })
        return batchResponse(201, 'Created', JSON.stringify({
          d: { ID: 18, Name: 'Activated product', __metadata: { uri: 'Products(18)', type: 'Demo.Product' } },
        }))
      },
    })
    model.setDeferredGroups(['inactiveProducts'])
    const context = model.createEntry<{ ID?: number, Name: string }>('/Products', {
      properties: { Name: 'New product' },
      groupId: 'inactiveProducts',
      inactive: true,
    })
    const created = context.created()
    const name = model.bindProperty<string>('Name', context)

    expect(context.isInactive()).toBe(true)
    expect(context.isTransient()).toBe(true)
    context.setProperty('Name', 'New product')
    expect(context.isInactive()).toBe(true)
    expect(model.hasPendingChanges('inactiveProducts')).toBe(false)
    await model.submitChanges({ groupId: 'inactiveProducts' })
    expect(requests).toHaveLength(0)

    await name.setValue('Activated product')
    expect(context.isInactive()).toBe(false)
    expect(model.hasPendingChanges('inactiveProducts')).toBe(true)
    expect(requests).toHaveLength(0)

    await model.submitChanges({ groupId: 'inactiveProducts' })
    await created

    expect(context.isTransient()).toBe(false)
    expect(context.getObject()).toMatchObject({ ID: 18, Name: 'Activated product' })
    expect(requests).toHaveLength(1)
    const batch = String(requests[0]?.init.body)
    expect(batch).toContain('POST Products HTTP/1.1')
    expect(batch).toContain('"Name":"Activated product"')
    expect(batch).not.toContain('MERGE Products')
    name.destroy()
  })

  it('cancels an inactive V2 createEntry without activating or sending a request', async () => {
    const fetcher = vi.fn(async () => batchResponse())
    const model = createODataV2Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher, csrfToken: 'token' })
    const context = model.createEntry('/Products', { properties: { Name: 'Cancel me' }, inactive: true })
    const created = expect(context.created()).rejects.toMatchObject({ name: 'AbortError' })

    expect(context.isInactive()).toBe(true)
    model.deleteCreatedEntry(context)
    await created

    expect(context.isInactive()).toBe(false)
    expect(model.hasPendingChanges('changes')).toBe(false)
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('activates an inactive V2 list-created context through direct setProperty', async () => {
    const batches: string[] = []
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      csrfToken: 'inactive-list-token',
      fetch: async (_input: RequestInfo | URL, init: RequestInit = {}) => {
        batches.push(String(init.body))
        return batchResponse(201, 'Created', JSON.stringify({
          d: { ID: 19, Name: 'List edit', __metadata: { uri: 'Products(19)', type: 'Demo.Product' } },
        }))
      },
    })
    const binding = model.bindList<{ ID: number, Name: string }>('/Products')
    const context = binding.create({ Name: 'New product' }, { groupId: 'inactiveList', inactive: true })
    const created = context.created()

    expect(binding.contexts.value).toContain(context)
    expect(binding.hasPendingChanges()).toBe(false)
    context.setProperty('Name', 'List edit')
    expect(context.isInactive()).toBe(false)
    expect(binding.hasPendingChanges()).toBe(true)
    await model.submitChanges({ groupId: 'inactiveList' })
    await created

    expect(batches).toHaveLength(1)
    expect(batches[0]).toContain('POST Products HTTP/1.1')
    expect(batches[0]).toContain('"Name":"List edit"')
    binding.destroy()
  })

  it('fires V2 createActivate and keeps a prevented context inactive until a later property change', async () => {
    const batches: string[] = []
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      csrfToken: 'create-activate-token',
      fetch: async (_input: RequestInfo | URL, init: RequestInit = {}) => {
        batches.push(String(init.body))
        return batchResponse(201, 'Created', JSON.stringify({
          d: { ID: 21, Name: 'Persisted', __metadata: { uri: 'Products(21)', type: 'Demo.Product' } },
        }))
      },
    })
    const binding = model.bindList<{ ID?: number, Name: string }>('/Products')
    let context: ODataContext<{ ID?: number, Name: string }> | undefined
    const handler = vi.fn((event: ODataCreateActivateEvent<{ ID?: number, Name: string }>) => {
      expect(event.context).toBe(context)
      expect(event.getId()).toBe('createActivate')
      expect(event.getSource()).toBe(binding)
      expect(event.getParameters().context).toBe(context)
      expect(event.getParameter('context')).toBe(context)
      expect(context?.isInactive()).toBe(true)
      event.preventDefault()
      expect(event.isDefaultPrevented()).toBe(true)
    })
    expect(binding.attachCreateActivate(handler)).toBe(binding)
    context = binding.create({ Name: 'Initial' }, { inactive: true, groupId: 'activation' })
    const created = context.created()

    context.setProperty('Name', 'Prevented edit')
    expect(handler).toHaveBeenCalledOnce()
    expect(context.isInactive()).toBe(true)
    expect(binding.hasPendingChanges()).toBe(false)
    expect(batches).toHaveLength(0)

    expect(binding.detachCreateActivate(handler)).toBe(binding)
    context.setProperty('Name', 'Persisted')
    expect(handler).toHaveBeenCalledOnce()
    expect(context.isInactive()).toBe(false)
    expect(binding.hasPendingChanges()).toBe(true)
    await model.submitChanges({ groupId: 'activation' })
    await created

    expect(batches).toHaveLength(1)
    expect(batches[0]).toContain('"Name":"Persisted"')
    expect(batches[0]).not.toContain('"Name":"Prevented edit"')
    binding.destroy()
  })

  it('keeps an inactive V4 list context local until its first changed property activates creation', async () => {
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init: RequestInit = {}) => {
      expect(init.method).toBe('POST')
      expect(JSON.parse(String(init.body))).toMatchObject({ ID: 1, Name: 'Activated' })
      return jsonResponse({ '@odata.id': 'Products(1)', 'ID': 1, 'Name': 'Activated' }, 201)
    })
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      csrfToken: 'inactive-v4-create-token',
      fetch: fetcher,
    })
    const binding = model.bindList('/Products')
    const context = binding.create({ ID: 1, Name: 'Initial' }, { inactive: true, groupId: '$direct' })
    const created = context.created()

    expect(context.isInactive()).toBe(true)
    expect(binding.hasPendingChanges()).toBe(false)
    expect(fetcher).not.toHaveBeenCalled()

    context.setProperty('Name', 'Activated')
    expect(context.isInactive()).toBe(false)
    expect(binding.hasPendingChanges()).toBe(true)
    await created

    expect(context.isTransient()).toBe(false)
    expect(context.getPath()).toBe('/Products(1)')
    expect(binding.hasPendingChanges()).toBe(false)
    expect(fetcher).toHaveBeenCalledOnce()
    binding.destroy()
  })

  it('rejects invalid V2 createEntry collection paths', () => {
    const model = createODataV2Model({ serviceUrl: 'https://example.test/odata', fetch: vi.fn() })

    expect(() => model.createEntry('')).toThrow('must identify a collection')
    expect(() => model.createEntry('/Products?active=true')).toThrow('must identify a collection')
  })

  it('creates a reactive transient row and submits its latest values through the V4 auto group', async () => {
    const batches: string[] = []
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      csrfToken: 'create-token',
      fetch: async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const url = new URL(input.toString())
        if (!url.pathname.endsWith('/$batch'))
          throw new Error(`Unexpected OData request: ${url.pathname}`)
        batches.push(String(init.body))
        return batchResponse(201, 'Created', JSON.stringify({ 'ID': 'new', 'Name': 'Server name', '@odata.id': 'Products(\'new\')' }))
      },
    })
    const binding = model.bindList<{ ID: string, Name: string }>('/Products')
    const context = binding.create({ Name: 'Initial name' })
    const created = context.created()

    expect(context.isTransient()).toBe(true)
    expect(context.isAddressable).toBe(false)
    expect(binding.contexts.value[0]).toBe(context)
    expect(binding.hasPendingChanges()).toBe(true)
    context.setProperty('Name', 'Edited before submit')
    await created

    expect(context.isTransient()).toBe(false)
    expect(context.isAddressable).toBe(true)
    expect(context.path).toBe('/Products(\'new\')')
    expect(context.getProperty('Name')).toBe('Server name')
    expect(binding.hasPendingChanges()).toBe(false)
    expect(batches).toHaveLength(1)
    expect(batches[0]).toContain('POST Products HTTP/1.1')
    expect(batches[0]).toContain(JSON.stringify({ Name: 'Edited before submit' }))
    binding.destroy()
  })

  it('retries a failed transient create on the next application-group submit without rejecting created()', async () => {
    const batches: string[] = []
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      csrfToken: 'create-token',
      fetch: async (_input: RequestInfo | URL, init: RequestInit = {}) => {
        batches.push(String(init.body))
        return batches.length === 1
          ? batchResponse(400, 'Bad Request', JSON.stringify({ error: { message: { value: 'Name is required' } } }))
          : batchResponse(201, 'Created', JSON.stringify({ 'ID': 'retry', 'Name': 'Accepted', '@odata.id': 'Products(\'retry\')' }))
      },
    })
    const binding = model.bindList<{ ID: string, Name: string }>('/Products')
    const context = binding.create({ Name: '' }, { groupId: 'productCreates' })
    const created = context.created()
    let settled = false
    void created.then(() => settled = true, () => settled = true)

    await model.submitBatch('productCreates')
    await Promise.resolve()
    expect(context.isTransient()).toBe(true)
    expect(binding.hasPendingChanges()).toBe(true)
    expect(binding.error.value?.message).toContain('Name is required')
    expect(settled).toBe(false)

    context.setProperty('Name', 'Corrected')
    await model.submitBatch('productCreates')
    await created

    expect(context.path).toBe('/Products(\'retry\')')
    expect(binding.error.value).toBeUndefined()
    expect(batches).toHaveLength(2)
    expect(batches[1]).toContain(JSON.stringify({ Name: 'Corrected' }))
    expect(binding.hasPendingChanges()).toBe(false)
    binding.destroy()
  })

  it('removes a transient row locally and rejects created() when deleted before submission', async () => {
    const fetcher = vi.fn(async () => batchResponse())
    const model = createODataV4Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher, csrfToken: 'create-token' })
    const binding = model.bindList('/Products')
    const context = binding.create({ Name: 'Cancel me' }, { groupId: 'productCreates' })
    const created = expect(context.created()).rejects.toMatchObject({ name: 'AbortError' })

    await context.delete()
    await created

    expect(binding.contexts.value).toEqual([])
    expect(binding.hasPendingChanges()).toBe(false)
    expect(model.hasPendingChanges('productCreates')).toBe(false)
    expect(fetcher).not.toHaveBeenCalled()
    binding.destroy()
  })

  it('removes a transient row when its deferred update group is reset', async () => {
    const fetcher = vi.fn(async () => batchResponse())
    const model = createODataV4Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher, csrfToken: 'create-token' })
    const binding = model.bindList('/Products')
    const context = binding.create({ Name: 'Reset me' }, { groupId: 'productCreates' })
    const created = expect(context.created()).rejects.toMatchObject({ name: 'AbortError' })

    await model.resetChanges('productCreates')
    await created

    expect(binding.contexts.value).toEqual([])
    expect(binding.hasPendingChanges()).toBe(false)
    expect(model.hasPendingChanges('productCreates')).toBe(false)
    expect(fetcher).not.toHaveBeenCalled()
    binding.destroy()
  })

  it('resolves a transient create from its Location header when the service returns no body', async () => {
    const requests: Array<{ url: URL, init: RequestInit }> = []
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      csrfToken: 'create-token',
      fetch: async (input: RequestInfo | URL, init: RequestInit = {}) => {
        requests.push({ url: new URL(input.toString()), init })
        return new Response(null, { status: 204, headers: { location: 'Products(\'direct\')' } })
      },
    })
    const binding = model.bindList<{ ID: string, Name: string }>('/Products')
    const context = binding.create({ ID: 'direct', Name: 'Locally available' }, { groupId: '$direct' })

    await context.created()

    expect(requests).toHaveLength(1)
    expect(requests[0]?.init.method).toBe('POST')
    expect(requests[0]?.url.pathname).toBe('/odata/Products')
    expect(context.path).toBe('/Products(\'direct\')')
    expect(context.isAddressable).toBe(true)
    expect(context.getProperty('Name')).toBe('Locally available')
    expect(context.isTransient()).toBe(false)
    binding.destroy()
  })

  it('resets a deferred V2 property edit and restores its original value', async () => {
    const fetcher = vi.fn(async () => batchResponse())
    const model = createODataV2Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher, csrfToken: 'token' })
    const context = new ODataContext('Products(\'reset\')', { ID: 'reset', Name: 'Before' })
    const property = model.bindProperty<string>('Name', context)
    const update = property.setValue('Draft')
    const updateRejected = expect(update).rejects.toThrow('were reset')

    expect(model.hasPendingChanges('changes')).toBe(true)
    await model.resetChanges()
    await updateRejected

    expect(context.getProperty('Name')).toBe('Before')
    expect(model.hasPendingChanges()).toBe(false)
    expect(fetcher).not.toHaveBeenCalled()
    property.destroy()
  })

  it('returns detached, merged V2 pending entity deltas and clears them after reset', async () => {
    const model = createODataV2Model({ serviceUrl: 'https://example.test/odata', fetch: vi.fn(), csrfToken: 'token' })
    const context = new ODataContext('Products(\'pending\')', { ID: 'pending', Name: 'Before', Details: { Code: 'A' } })
    const name = model.bindProperty<string>('Name', context, { groupId: 'nameEdits' })
    const code = model.bindProperty<string>('Details/Code', context, { groupId: 'detailEdits' })
    const nameUpdate = name.setValue('After')
    const codeUpdate = code.setValue('B')
    const nameReset = expect(nameUpdate).rejects.toThrow('were reset')
    const codeReset = expect(codeUpdate).rejects.toThrow('were reset')
    const key = model.getKey(context)!

    expect(model.getPendingChanges()).toEqual({ [key]: { Name: 'After', Details: { Code: 'B' } } })
    const snapshot = model.getPendingChanges()
    ;(snapshot[key] as any).Details.Code = 'Modified outside the model'
    expect(model.getPendingChanges()).toEqual({ [key]: { Name: 'After', Details: { Code: 'B' } } })

    await model.resetChanges()
    await Promise.all([nameReset, codeReset])
    expect(model.getPendingChanges()).toEqual({})
    name.destroy()
    code.destroy()
  })

  it('includes active V2 transient creates in the pending-change snapshot', async () => {
    const fetcher = vi.fn()
    const model = createODataV2Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher, csrfToken: 'token' })
    const binding = model.bindList<{ ID: number, Name: string }>('/Products')
    const context = binding.create({ ID: 17, Name: 'Local product' }, { groupId: 'productCreates' })
    const key = context.getPath().replace(/^\/+/, '')

    expect(model.getPendingChanges()).toEqual({ [key]: { ID: 17, Name: 'Local product' } })
    context.setProperty('Name', 'Edited before submit')
    expect(model.getPendingChanges()).toEqual({ [key]: { ID: 17, Name: 'Edited before submit' } })

    await model.resetChanges('productCreates')
    expect(model.getPendingChanges()).toEqual({})
    expect(fetcher).not.toHaveBeenCalled()
    binding.destroy()
  })

  it('stores backend errors as Vue state and rejects direct binding requests', async () => {
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async () => jsonResponse({ error: { message: 'Forbidden' } }, 403),
    })
    const binding = model.bindList('/Products')

    await expect(binding.requestContexts()).rejects.toThrow('Forbidden')
    expect(binding.error.value?.message).toBe('Forbidden')
    binding.destroy()
  })

  it('supports OData V4 entity CRUD and actions with cached CSRF and ETags', async () => {
    const requests: Array<{ url: URL, init: RequestInit }> = []
    const fetcher = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(input.toString())
      requests.push({ url, init })
      if (url.pathname.endsWith('/$metadata'))
        return new Response('<edmx:Edmx />', { headers: { 'x-csrf-token': 'v4-token' } })
      if (init.method === 'GET')
        return jsonResponse({ ID: 'A', Name: 'Alpha' })
      if (init.method === 'POST' && url.pathname.endsWith('/Products'))
        return jsonResponse({ ID: 'B', Name: 'Beta' }, 201)
      if (init.method === 'POST')
        return new Response(null, { status: 204 })
      return new Response(null, { status: 204 })
    })
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      sapParams: { 'sap-client': 701, 'sap-language': 'DE' },
      fetch: fetcher,
    })

    await expect(model.read<{ ID: string, Name: string }>('Products(\'A\')', { $select: 'ID,Name' }))
      .resolves
      .toEqual({ ID: 'A', Name: 'Alpha' })
    await expect(model.create<{ ID: string, Name: string }>('Products', { Name: 'Beta' }))
      .resolves
      .toEqual({ ID: 'B', Name: 'Beta' })
    await model.update('Products(\'A\')', { Name: 'Changed' }, { etag: 'W/"1"' })
    await model.delete('Products(\'A\')', { etag: 'W/"2"' })
    await expect(model.executeAction('Products(\'A\')/com.example.Archive', { reason: 'obsolete' }))
      .resolves
      .toBeUndefined()

    const csrfRequests = requests.filter(request => request.url.pathname.endsWith('/$metadata'))
    expect(csrfRequests).toHaveLength(1)
    expect(new Headers(csrfRequests[0]!.init.headers).get('x-csrf-token')).toBe('Fetch')
    expect(requests.every(({ url }) => url.searchParams.get('sap-client') === '701' && url.searchParams.get('sap-language') === 'DE')).toBe(true)
    const readRequest = requests.find(request => request.init.method === 'GET' && !request.url.pathname.endsWith('/$metadata'))!
    expect(readRequest.url.searchParams.get('$select')).toBe('ID,Name')
    const updateRequest = requests.find(request => request.init.method === 'PATCH')!
    expect(updateRequest.url.pathname).toBe('/odata/Products(\'A\')')
    expect(new Headers(updateRequest.init.headers).get('x-csrf-token')).toBe('v4-token')
    expect(new Headers(updateRequest.init.headers).get('If-Match')).toBe('W/"1"')
    expect(updateRequest.init.body).toBe(JSON.stringify({ Name: 'Changed' }))
    expect(requests.find(request => request.init.method === 'DELETE')?.init.headers).toBeDefined()
  })

  it('uses OData V2 entity envelopes and MERGE for partial updates', async () => {
    const requests: Array<{ url: URL, init: RequestInit }> = []
    const fetcher = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(input.toString())
      requests.push({ url, init })
      if (init.method === 'POST')
        return jsonResponse({ d: { ID: 'B', Name: 'Beta' } }, 201)
      return new Response(null, { status: 204 })
    })
    const model = createODataV2Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher, csrfToken: 'v2-token' })

    await expect(model.create<{ ID: string, Name: string }>('Products', { Name: 'Beta' }))
      .resolves
      .toEqual({ ID: 'B', Name: 'Beta' })
    await model.update('Products(\'B\')', { Name: 'Renamed' })
    await model.remove('Products(\'B\')')

    expect(requests.map(request => request.init.method)).toEqual(['POST', 'MERGE', 'DELETE'])
    expect(new Headers(requests[0]!.init.headers).get('x-csrf-token')).toBe('v2-token')
    expect(requests[1]!.init.body).toBe(JSON.stringify({ Name: 'Renamed' }))
    expect(requests[1]!.url.searchParams.get('$format')).toBeNull()
  })

  it('emits SAP-shaped request lifecycle events for direct OData V2 requests', async () => {
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      useBatch: false,
      tokenHandling: false,
      fetch: async () => jsonResponse({ d: { ID: '1', Name: 'Alpha' } }),
    })
    const eventOrder: string[] = []
    const listenerContext = { name: 'request listener' }
    const sentData = { source: 'sent data' }
    let actualSentData: unknown
    let requestId: string | undefined
    const sentHandler = function (this: unknown, event: ODataModelEvent, data?: unknown) {
      expect(this).toBe(listenerContext)
      actualSentData = data
      eventOrder.push('sent')
      expect(event.getSource()).toBe(model)
      expect(event.getParameter('method')).toBe('GET')
      expect(event.getParameter('url')).toBe('https://example.test/odata/Products')
      requestId = event.getParameter<string>('ID')
      expect(requestId).toMatch(/^request-/)
    }
    model.attachRequestSent(sentData, sentHandler, listenerContext)
    model.attachRequestCompleted((event) => {
      eventOrder.push('completed')
      const parameters = event.getParameters()
      expect(parameters.ID).toBe(requestId)
      expect(parameters.success).toBe(true)
      expect(parameters.response?.success).toBe(true)
      expect(parameters.response?.statusCode).toBe(200)
      expect(parameters.response?.responseText).toBe(JSON.stringify({ d: { ID: '1', Name: 'Alpha' } }))
    })

    await expect(model.read<{ ID: string, Name: string }>('/Products')).resolves.toEqual({ ID: '1', Name: 'Alpha' })
    expect(eventOrder).toEqual(['sent', 'completed'])
    expect(actualSentData).toBe(sentData)

    model.detachRequestSent(sentHandler, listenerContext)
    await model.read('/Products')
    expect(eventOrder).toEqual(['sent', 'completed', 'completed'])

    const listenerError = new Error('application listener failure')
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {})
    const isolated = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      useBatch: false,
      tokenHandling: false,
      fetch: async () => jsonResponse({ d: { ID: '2' } }),
    })
    isolated.attachRequestSent(() => {
      throw listenerError
    })
    try {
      await expect(isolated.read('/Products')).resolves.toEqual({ ID: '2' })
      expect(errorLog).toHaveBeenCalledWith('Error in OData model requestSent event listener.', listenerError)
    }
    finally {
      errorLog.mockRestore()
    }
  })

  it('reports failed OData V2 HTTP and transport requests through lifecycle events', async () => {
    const httpFailure = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      useBatch: false,
      tokenHandling: false,
      fetch: async () => new Response(JSON.stringify({ error: { message: 'Unavailable' } }), { status: 503, statusText: 'Service Unavailable' }),
    })
    const failedEvents: Array<Record<string, unknown>> = []
    httpFailure.attachRequestFailed(event => failedEvents.push({ ...event.getParameters() }))

    await expect(httpFailure.read('/Products')).rejects.toThrow('Unavailable')
    expect(failedEvents).toHaveLength(1)
    expect(failedEvents[0]).toMatchObject({
      success: false,
      message: 'Unavailable',
      statusCode: '503',
      statusText: 'Service Unavailable',
      responseText: JSON.stringify({ error: { message: 'Unavailable' } }),
      response: {
        success: false,
        statusCode: 503,
        statusText: 'Service Unavailable',
      },
    })
    expect(failedEvents[0]?.errorobject).toBeInstanceOf(ODataRequestError)

    const transportFailure = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      useBatch: false,
      tokenHandling: false,
      fetch: async () => { throw new TypeError('Network unavailable') },
    })
    let transportEvent: Record<string, unknown> | undefined
    transportFailure.attachRequestFailed(event => transportEvent = { ...event.getParameters() })
    await expect(transportFailure.read('/Products')).rejects.toThrow('Network unavailable')
    expect(transportEvent).toMatchObject({ success: false, statusCode: '0', message: 'Network unavailable' })
    expect((transportEvent?.response as Record<string, unknown>)?.statusCode).toBe(0)

    const abortedController = new AbortController()
    abortedController.abort()
    const aborted = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      useBatch: false,
      tokenHandling: false,
      fetch: async () => { throw new DOMException('This operation was aborted.', 'AbortError') },
    })
    const completed = vi.fn()
    const abortFailures = vi.fn()
    aborted.attachRequestCompleted(completed)
    aborted.attachRequestFailed(abortFailures)
    await expect(aborted.read('/Products', undefined, { signal: abortedController.signal })).rejects.toThrow('aborted')
    expect(completed).toHaveBeenCalledOnce()
    expect(completed.mock.calls[0]![0].getParameter('success')).toBe(false)
    expect(abortFailures).not.toHaveBeenCalled()
  })

  it('fires OData V2 batch and embedded request events with SAP-shaped request groups', async () => {
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      csrfToken: 'batch-events-token',
      fetch: async () => batchResponse(),
    })
    const eventOrder: string[] = []
    const context = { name: 'batch event listener' }
    const sentData = { source: 'batch sent data' }
    let actualData: unknown
    let innerRequestId: string | undefined
    let batchRequestId: string | undefined
    const innerSent = (event: ODataModelEvent) => {
      eventOrder.push('requestSent')
      innerRequestId = event.getParameter<string>('ID')
      expect(event.getParameter('method')).toBe('MERGE')
    }
    model.attachRequestSent(innerSent)
    model.attachRequestCompleted((event) => {
      eventOrder.push('requestCompleted')
      expect(event.getParameter('ID')).toBe(innerRequestId)
      expect(event.getParameter('success')).toBe(true)
      expect(event.getParameter<ODataModelEventResponse>('response')?.statusCode).toBe(204)
    })
    model.attachBatchRequestSent(sentData, function (this: unknown, event: ODataModelEvent, data?: unknown) {
      eventOrder.push('batchRequestSent')
      expect(this).toBe(context)
      actualData = data
      batchRequestId = event.getParameter<string>('ID')
      expect(event.getParameter('url')).toBe('https://example.test/odata/$batch')
      expect(event.getParameter('method')).toBe('POST')
      const requests = event.getParameter<Array<ODataBatchEventRequest | ODataBatchEventRequest[]>>('requests')
      expect(Array.isArray(requests?.[0])).toBe(true)
      expect((requests?.[0] as ODataBatchEventRequest[])[0]).toMatchObject({
        url: 'https://example.test/odata/Products(1)',
        method: 'MERGE',
      })
    }, context)
    model.attachBatchRequestCompleted((event) => {
      eventOrder.push('batchRequestCompleted')
      expect(event.getParameter('ID')).toBe(batchRequestId)
      expect(event.getParameter('success')).toBe(true)
      const requests = event.getParameter<Array<ODataBatchEventRequest | ODataBatchEventRequest[]>>('requests')
      expect((requests?.[0] as ODataBatchEventRequest[])[0]).toMatchObject({
        success: true,
        response: { success: true, statusCode: 204 },
      })
    })

    const update = model.update('/Products(1)', { Name: 'Changed' }, { groupId: 'changes' })
    await model.submitChanges()
    await update

    expect(eventOrder).toEqual(['requestSent', 'batchRequestSent', 'requestCompleted', 'batchRequestCompleted'])
    expect(actualData).toBe(sentData)
    expect(batchRequestId).not.toBe(innerRequestId)
  })

  it('separates an embedded OData failure from an outer batch transport failure', async () => {
    const innerFailure = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      csrfToken: 'batch-inner-failure-token',
      fetch: async () => batchResponse(400, 'Bad Request', JSON.stringify({ error: { message: { value: 'Change rejected' } } })),
    })
    const innerEvents: string[] = []
    innerFailure.attachRequestCompleted((event) => {
      innerEvents.push('requestCompleted')
      expect(event.getParameter('success')).toBe(false)
      expect(event.getParameter('message')).toBe('Change rejected')
    })
    innerFailure.attachRequestFailed((event) => {
      innerEvents.push('requestFailed')
      expect(event.getParameter('message')).toBe('Change rejected')
    })
    innerFailure.attachBatchRequestCompleted((event) => {
      innerEvents.push('batchRequestCompleted')
      expect(event.getParameter('success')).toBe(true)
      const requests = event.getParameter<Array<ODataBatchEventRequest | ODataBatchEventRequest[]>>('requests')
      expect((requests?.[0] as ODataBatchEventRequest[])[0]).toMatchObject({
        success: false,
        response: { statusCode: 400 },
      })
    })
    const innerUpdate = innerFailure.update('/Products(1)', { Name: 'Rejected' }, { groupId: 'changes' })
    await innerFailure.submitChanges()
    await expect(innerUpdate).rejects.toThrow('Change rejected')
    expect(innerEvents).toEqual(['requestCompleted', 'requestFailed', 'batchRequestCompleted'])

    const outerFailure = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      csrfToken: 'batch-outer-failure-token',
      fetch: async () => new Response(JSON.stringify({ error: { message: 'Batch unavailable' } }), {
        status: 503,
        statusText: 'Service Unavailable',
      }),
    })
    const outerEvents: string[] = []
    outerFailure.attachRequestFailed((event) => {
      outerEvents.push('requestFailed')
      expect(event.getParameter('statusCode')).toBe('503')
    })
    outerFailure.attachBatchRequestCompleted((event) => {
      outerEvents.push('batchRequestCompleted')
      expect(event.getParameter('success')).toBe(false)
    })
    outerFailure.attachBatchRequestFailed((event) => {
      outerEvents.push('batchRequestFailed')
      expect(event.getParameter('message')).toBe('Batch unavailable')
    })
    const outerUpdate = outerFailure.update('/Products(1)', { Name: 'Retry later' }, { groupId: 'changes' })
    await expect(outerFailure.submitChanges()).rejects.toThrow('Batch unavailable')
    await expect(outerUpdate).rejects.toThrow('Batch unavailable')
    expect(outerEvents).toEqual(['requestFailed', 'batchRequestCompleted', 'batchRequestFailed'])
  })

  it('keeps generic request lifecycle events unsupported for OData V4', async () => {
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async () => jsonResponse({ ID: '1' }),
    })
    const handler = vi.fn()
    model.attachRequestSent(handler)
    model.attachRequestCompleted(handler)
    model.attachRequestFailed(handler)

    await model.read('/Products')
    expect(handler).not.toHaveBeenCalled()
  })

  it('refreshes only affected active V2 list and context bindings after a successful change', async () => {
    const requests: Array<{ url: URL, init: RequestInit }> = []
    let product = { ID: '1', Name: 'Before' }
    const fetcher = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(input.toString())
      requests.push({ url, init })
      if (init.method === 'GET' && url.pathname.endsWith('/Products'))
        return jsonResponse({ d: { results: [product], __count: '1' } })
      if (init.method === 'GET' && url.pathname.endsWith('/Products(1)'))
        return jsonResponse({ d: product })
      if (init.method === 'GET' && url.pathname.endsWith('/Suppliers'))
        return jsonResponse({ d: { results: [{ ID: 'S1', Name: 'Supplier' }], __count: '1' } })
      if (init.method === 'MERGE') {
        product = { ...product, ...JSON.parse(String(init.body)) as typeof product }
        return new Response(null, { status: 204 })
      }
      return new Response(null, { status: 204 })
    })
    const model = createODataV2Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher, csrfToken: 'token', defaultCountMode: 'None' })
    const products = model.bindList<{ ID: string, Name: string }>('/Products', { pageSize: 1 })
    const suppliers = model.bindList<{ ID: string, Name: string }>('/Suppliers', { pageSize: 1 })
    const productContext = model.bindContext<{ ID: string, Name: string }>('/Products(1)')

    expect(model.getRefreshAfterChange()).toBe(true)
    await Promise.all([
      products.requestContexts(0, 1),
      suppliers.requestContexts(0, 1),
      productContext.ready,
    ])
    expect(requests.filter(request => request.init.method === 'GET')).toHaveLength(3)

    await model.update('/Products(1)', { Name: 'After' }, { groupId: '$direct' })

    const refreshedReads = requests.filter(request => request.init.method === 'GET')
    expect(refreshedReads).toHaveLength(5)
    expect(refreshedReads.filter(request => request.url.pathname.endsWith('/Suppliers'))).toHaveLength(1)
    expect(products.contexts.value[0]?.getProperty('Name')).toBe('After')
    expect(productContext.context.value?.getProperty('Name')).toBe('After')
    products.destroy()
    suppliers.destroy()
    productContext.destroy()
  })

  it('supports model-wide and per-write V2 refreshAfterChange overrides', async () => {
    const requests: Array<{ url: URL, init: RequestInit }> = []
    const fetcher = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(input.toString())
      requests.push({ url, init })
      if (init.method === 'GET')
        return jsonResponse({ d: { results: [{ ID: '1', Name: 'Product' }], __count: '1' } })
      return new Response(null, { status: 204 })
    })
    const model = createODataV2Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher, csrfToken: 'token', defaultCountMode: 'None' })
    const list = model.bindList<{ ID: string, Name: string }>('/Products', { pageSize: 1 })
    await list.requestContexts(0, 1)
    expect(requests.filter(request => request.init.method === 'GET')).toHaveLength(1)

    model.setRefreshAfterChange(false)
    expect(model.getRefreshAfterChange()).toBe(false)
    await model.update('/Products(1)', { Name: 'No refresh' }, { groupId: '$direct' })
    expect(requests.filter(request => request.init.method === 'GET')).toHaveLength(1)

    await model.update('/Products(1)', { Name: 'Explicit refresh' }, { groupId: '$direct', refreshAfterChange: true })
    expect(requests.filter(request => request.init.method === 'GET')).toHaveLength(2)

    model.setRefreshAfterChange(true)
    await model.update('/Products(1)', { Name: 'Explicit no refresh' }, { groupId: '$direct', refreshAfterChange: false })
    expect(requests.filter(request => request.init.method === 'GET')).toHaveLength(2)
    await model.update('/Products(1)', { Name: 'Model default' }, { groupId: '$direct' })
    expect(requests.filter(request => request.init.method === 'GET')).toHaveLength(3)

    const configuredOff = createODataV2Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher, refreshAfterChange: false })
    expect(configuredOff.getRefreshAfterChange()).toBe(false)
    list.destroy()
  })

  it('rejects write operations when the service cannot provide a CSRF token', async () => {
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      fetch: async () => new Response('<metadata />'),
    })

    await expect(model.create('Products', { Name: 'No token' })).rejects.toThrow('did not return an x-csrf-token')
  })
})
