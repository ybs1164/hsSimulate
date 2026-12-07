{-# LANGUAGE OverloadedStrings #-}

module GraphAst (moduleAst) where

import Control.Monad (when)
import Data.Aeson (Value (Null, Object), object, toJSON, (.=))
import Data.Aeson.Key (Key)
import qualified Data.Aeson.KeyMap as KeyMap
import Data.Aeson.Types (Pair)
import Data.Maybe (isJust)
import qualified Language.Haskell.Exts as H

import SourceOffsets (SourceOffsets, spanSuffix, spanValue)

type Ann = H.SrcSpanInfo
type Conversion a = Either Value a
type Json = Conversion Value

unsupported :: SourceOffsets -> Ann -> String -> Conversion a
unsupported offsets location message =
  Left (object ["stage" .= ("support" :: String), "message" .= message, "span" .= spanValue offsets location])

node :: SourceOffsets -> Ann -> String -> [Pair] -> Value
node offsets location kind fields =
  object (["k" .= kind, "span" .= spanValue offsets location] ++ fields)

field :: Key -> Json -> Conversion Pair
field key value = (key .=) <$> value

values :: (a -> Json) -> [a] -> Json
values convert = fmap toJSON . mapM convert

optional :: (a -> Json) -> Maybe a -> Json
optional convert = maybe (pure Null) convert

withField :: Pair -> Value -> Value
withField (key, value) (Object fields) = Object (KeyMap.insert key value fields)
withField _ value = value

nameText :: H.Name l -> String
nameText name = case name of
  H.Ident _ value -> value
  H.Symbol _ value -> value

moduleName :: H.ModuleName l -> String
moduleName (H.ModuleName _ value) = value

named :: SourceOffsets -> H.Name Ann -> Value
named offsets name = object ["name" .= nameText name, "span" .= spanValue offsets (H.ann name)]

qualified :: SourceOffsets -> H.QName Ann -> Conversion [Pair]
qualified offsets name = case name of
  H.Qual _ qualifier part ->
    let terminal = nameText part
    in pure ["qual" .= moduleName qualifier, "name" .= terminal, "nameSpan" .= spanSuffix offsets (H.ann part) terminal]
  H.UnQual _ part ->
    pure ["name" .= nameText part, "nameSpan" .= spanValue offsets (H.ann part)]
  H.Special at special -> do
    label <- case special of
      H.UnitCon _ -> pure "()"
      H.ListCon _ -> pure "[]"
      H.FunCon _ -> pure "->"
      H.TupleCon _ H.Boxed size -> pure ("(" ++ replicate (size - 1) ',' ++ ")")
      H.Cons _ -> pure ":"
      H.ExprHole _ -> pure "_"
      _ -> unsupported offsets at "This special constructor cannot be represented as a graph."
    pure ["name" .= label, "nameSpan" .= spanValue offsets at]

qualifiedText :: SourceOffsets -> H.QName Ann -> Conversion String
qualifiedText offsets name = case name of
  H.Qual _ _ part -> pure (nameText part)
  H.UnQual _ part -> pure (nameText part)
  H.Special at _ -> unsupported offsets at "A declared name is required here."

operator :: SourceOffsets -> H.QOp Ann -> Json
operator offsets op = case op of
  H.QVarOp at name -> build at False name
  H.QConOp at name -> build at True name
  where
    build at isConstructor name = do
      fields <- qualified offsets name
      pure (object (["span" .= spanValue offsets at, "con" .= isConstructor] ++ fields))

moduleAst :: SourceOffsets -> H.Module Ann -> Json
moduleAst offsets parsed = case parsed of
  H.Module _ header _ imports declarations -> do
    headerValue <- optional moduleHead header
    importValues <- values importDecl imports
    declValues <- concat <$> mapM (declaration offsets) declarations
    pure (object ["module" .= headerValue, "imports" .= importValues, "decls" .= declValues])
  _ -> unsupported offsets (H.ann parsed) "Only ordinary Haskell modules can be represented as a graph."
  where
    moduleHead (H.ModuleHead at name _ exports) = do
      items <- optional exportList exports
      pure (object ["name" .= moduleName name, "span" .= spanValue offsets (H.ann name),
                    "keywordSpan" .= spanValue offsets at, "exports" .= items])
    exportList (H.ExportSpecList _ exports) = values exportItem exports
    exportItem spec = case spec of
      H.EVar at name -> item at <$> qualifiedText offsets name
      H.EAbs at _ name -> importType at False [] <$> qualifiedText offsets name
      H.EThingWith at wildcard name children ->
        importType at (hasWildcard wildcard) (map childName children) <$> qualifiedText offsets name
      H.EModuleContents at name ->
        pure (object ["module" .= moduleName name, "span" .= spanValue offsets at])
    hasWildcard wildcard = case wildcard of
      H.EWildcard _ _ -> True
      H.NoWildcard _ -> False
    importDecl imp = do
      let at = H.importAnn imp
          name = H.importModule imp
      when (H.importSrc imp || H.importSafe imp || isJust (H.importPkg imp)) $
        unsupported offsets at "Package, SOURCE and safe imports are not supported by the graph compiler."
      (hidden, items) <- case H.importSpecs imp of
        Nothing -> pure (False, Null)
        Just (H.ImportSpecList _ hiding specs) -> (,) hiding <$> values importItem specs
      pure (node offsets at "import"
        ["name" .= moduleName name, "nameSpan" .= spanValue offsets (H.ann name),
         "qualified" .= H.importQualified imp, "alias" .= fmap moduleName (H.importAs imp),
         "hiding" .= hidden, "items" .= items])
    importItem spec = pure $ case spec of
      H.IVar at name -> item at (nameText name)
      H.IAbs at _ name -> importType at False [] (nameText name)
      H.IThingAll at name -> importType at True [] (nameText name)
      H.IThingWith at name children -> importType at False (map childName children) (nameText name)
    item at name = object ["name" .= (name :: String), "span" .= spanValue offsets at]
    importType at allChildren children name =
      object ["name" .= (name :: String), "span" .= spanValue offsets at, "type" .= True,
              "all" .= allChildren, "subs" .= (children :: [String])]
    childName child = case child of
      H.VarName _ name -> nameText name
      H.ConName _ name -> nameText name

declaration :: SourceOffsets -> H.Decl Ann -> Conversion [Value]
declaration offsets decl = case decl of
  H.TypeSig at names typ -> one at "sig" [pure ("names" .= map (named offsets) names), field "type" (signature offsets typ)]
  H.FunBind _ matches -> mapM match matches
  H.PatBind at pat right whereBinds -> do
    rhs <- rightHandSide offsets right whereBinds
    case pat of
      H.PVar _ name -> pure [function at name False [] rhs]
      _ -> one at "pat" [field "pat" (patternAst offsets pat), pure ("rhs" .= rhs)]
  H.InfixDecl at association precedence ops -> one at "fixity"
    [pure ("assoc" .= assoc association), pure ("prec" .= maybe 9 id precedence), pure ("ops" .= map fixityName ops)]
  H.TypeDecl at headType body -> do
    headFields <- declarationHead offsets headType
    bodyField <- field "type" (typeAst offsets body)
    pure [node offsets at "type" (bodyField : headFields)]
  H.DataDecl at kind context headType constructors derives -> do
    _ <- contextAst offsets context
    headFields <- declarationHead offsets headType
    cons <- values (constructor offsets) constructors
    classes <- concat <$> mapM (derivingNames offsets) derives
    let newtypeDecl = case kind of
          H.NewType _ -> True
          H.DataType _ -> False
    pure [node offsets at "data" (headFields ++ ["newtype" .= newtypeDecl, "cons" .= cons, "deriving" .= classes])]
  H.ClassDecl at context headType fundeps body -> do
    (name, args) <- headParts offsets headType
    case (args, fundeps) of
      ([param], []) -> one at "class"
        [pure ("name" .= nameText name), pure ("nameSpan" .= spanValue offsets (H.ann name)),
         pure ("param" .= nameText param), field "ctx" (contextAst offsets context),
         field "decls" (toJSON . concat <$> mapM classMember (maybe [] id body))]
      _ -> unsupported offsets at "Only classes with one type variable and no functional dependencies are supported."
  H.InstDecl at _ rule body -> do
    (context, cls, args) <- instanceParts offsets rule
    case args of
      [headType] -> do
        clsName <- qualifiedText offsets cls
        one at "instance"
          [pure ("cls" .= clsName), pure ("clsSpan" .= spanValue offsets (H.ann cls)),
           field "ctx" (contextAst offsets context), field "head" (typeAst offsets headType),
           field "decls" (toJSON . concat <$> mapM instanceMember (maybe [] id body))]
      _ -> unsupported offsets at "Only instances with one class argument are supported."
  -- The browser parser treats these pragmas as comments too.
  H.InlineSig {} -> pure []
  H.InlineConlikeSig {} -> pure []
  H.SpecSig {} -> pure []
  H.SpecInlineSig {} -> pure []
  H.InstSig {} -> pure []
  H.DeprPragmaDecl {} -> pure []
  H.WarnPragmaDecl {} -> pure []
  H.RulePragmaDecl {} -> pure []
  _ -> unsupported offsets (H.ann decl) "This declaration is not supported by the graph compiler."
  where
    one at kind fields = (:[]) . node offsets at kind <$> sequence fields
    function at name infixDef pats rhs = node offsets at "fun"
      ["name" .= nameText name, "nameSpan" .= spanValue offsets (H.ann name), "infix" .= infixDef,
       "pats" .= (pats :: [Value]), "rhs" .= rhs]
    match entry = do
      let (at, name, infixDef, pats, rhs, wheres) = case entry of
            H.Match location n ps right local -> (location, n, False, ps, right, local)
            H.InfixMatch location pat n ps right local -> (location, n, True, pat : ps, right, local)
      function at name infixDef <$> mapM (patternAst offsets) pats <*> rightHandSide offsets rhs wheres
    fixityName op = case op of
      H.VarOp _ name -> named offsets name
      H.ConOp _ name -> named offsets name
    assoc association = case association of
      H.AssocNone _ -> "n" :: String
      H.AssocLeft _ -> "l"
      H.AssocRight _ -> "r"
    classMember member = case member of
      H.ClsDecl _ ordinary -> declaration offsets ordinary
      _ -> unsupported offsets (H.ann member) "Associated types and default signatures are not supported."
    instanceMember member = case member of
      H.InsDecl _ ordinary -> declaration offsets ordinary
      _ -> unsupported offsets (H.ann member) "Associated type and data instances are not supported."

declarationHead :: SourceOffsets -> H.DeclHead Ann -> Conversion [Pair]
declarationHead offsets headType = do
  (name, params) <- headParts offsets headType
  pure ["name" .= nameText name, "nameSpan" .= spanValue offsets (H.ann name), "params" .= map (named offsets) params]

headParts :: SourceOffsets -> H.DeclHead Ann -> Conversion (H.Name Ann, [H.Name Ann])
headParts offsets = walk []
  where
    walk params headType = case headType of
      H.DHead _ name -> pure (name, params)
      H.DHParen _ inner -> walk params inner
      H.DHApp _ inner (H.UnkindedVar _ param) -> walk (param : params) inner
      _ -> unsupported offsets (H.ann headType) "This declaration head is not supported."

instanceParts :: SourceOffsets -> H.InstRule Ann -> Conversion (Maybe (H.Context Ann), H.QName Ann, [H.Type Ann])
instanceParts offsets rule = case rule of
  H.IParen _ inner -> instanceParts offsets inner
  H.IRule _ Nothing context headType -> walk context [] headType
  _ -> unsupported offsets (H.ann rule) "Explicitly quantified instances are not supported."
  where
    walk context args headType = case headType of
      H.IHCon _ name -> pure (context, name, args)
      H.IHParen _ inner -> walk context args inner
      H.IHApp _ inner arg -> walk context (arg : args) inner
      _ -> unsupported offsets (H.ann headType) "Infix instance heads are not supported."

constructor :: SourceOffsets -> H.QualConDecl Ann -> Json
constructor offsets (H.QualConDecl at variables context declaration') = do
  when (isJust variables || isJust context) $
    unsupported offsets at "Existential data constructors are not supported."
  case declaration' of
    H.ConDecl _ name fields -> result name False False <$> mapM unnamed fields
    H.InfixConDecl _ left name right -> result name False True <$> mapM unnamed [left, right]
    H.RecDecl _ name fields -> result name True False . concat <$> mapM record fields
  where
    result name recordFlag infixFlag fields = object
      ["name" .= nameText name, "span" .= spanValue offsets (H.ann name), "record" .= recordFlag,
       "infix" .= infixFlag, "fields" .= (fields :: [Value])]
    unnamed typ = do
      body <- typeAst offsets typ
      pure (object ["name" .= Null, "type" .= body])
    record (H.FieldDecl _ names typ) = do
      body <- typeAst offsets typ
      pure [object ["name" .= nameText name, "span" .= spanValue offsets (H.ann name), "type" .= body] | name <- names]

derivingNames :: SourceOffsets -> H.Deriving Ann -> Conversion [Value]
derivingNames offsets (H.Deriving _ _ rules) = mapM name rules
  where
    name rule = do
      (_, cls, args) <- instanceParts offsets rule
      when (not (null args)) $
        unsupported offsets (H.ann rule) "A deriving clause must list class names."
      text <- qualifiedText offsets cls
      pure (object ["name" .= text, "span" .= spanValue offsets (H.ann cls)])

signature :: SourceOffsets -> H.Type Ann -> Json
signature offsets typ = do
  let (context, body) = case typ of
        H.TyForall _ Nothing predicates inner -> (predicates, inner)
        _ -> (Nothing, typ)
  ctx <- contextAst offsets context
  result <- typeAst offsets body
  pure (object ["ctx" .= ctx, "type" .= result, "span" .= spanValue offsets (H.ann typ)])

contextAst :: SourceOffsets -> Maybe (H.Context Ann) -> Json
contextAst offsets = values assertion . maybe [] constraints
  where
    constraints context = case context of
      H.CxSingle _ item -> [item]
      H.CxTuple _ items -> items
      H.CxEmpty _ -> []
    assertion item = case item of
      H.ParenA _ inner -> assertion inner
      H.TypeA at (H.TyApp _ (H.TyCon _ cls) typ) -> do
        name <- qualifiedText offsets cls
        body <- typeAst offsets typ
        pure (object ["cls" .= name, "type" .= body, "span" .= spanValue offsets at])
      _ -> unsupported offsets (H.ann item) "A constraint must have one class argument."

typeAst :: SourceOffsets -> H.Type Ann -> Json
typeAst offsets typ = case typ of
  H.TyVar at name -> pure (node offsets at "tvar" ["name" .= nameText name])
  H.TyCon at name -> node offsets at "tcon" <$> qualified offsets name
  H.TyFun at from to -> make at "tfun" [field "from" (next from), field "to" (next to)]
  H.TyApp at fn arg -> make at "tapp" [field "fn" (next fn), field "arg" (next arg)]
  H.TyList at element -> make at "tlist" [field "elem" (next element)]
  H.TyTuple at H.Boxed elements -> make at "ttuple" [field "items" (values next elements)]
  H.TyParen at inner -> withField ("span" .= spanValue offsets at) <$> next inner
  H.TyBang _ _ _ inner -> next inner
  _ -> unsupported offsets (H.ann typ) "This type syntax is not supported by the graph compiler."
  where
    make at kind fields = node offsets at kind <$> sequence fields
    next = typeAst offsets

bindings :: SourceOffsets -> H.Binds Ann -> Json
bindings offsets binds = case binds of
  H.BDecls _ ordinary -> toJSON . concat <$> mapM (declaration offsets) ordinary
  _ -> unsupported offsets (H.ann binds) "Implicit parameters are not supported."

rightHandSide :: SourceOffsets -> H.Rhs Ann -> Maybe (H.Binds Ann) -> Json
rightHandSide offsets rhs wheres = do
  local <- maybe (pure (toJSON ([] :: [Value]))) (bindings offsets) wheres
  (body, guards) <- case rhs of
    H.UnGuardedRhs _ expression -> (,) <$> expressionAst offsets expression <*> pure ([] :: [Value])
    H.GuardedRhss _ alternatives -> (,) Null <$> mapM guarded alternatives
  pure (object ["body" .= body, "guards" .= guards, "wheres" .= local])
  where
    guarded (H.GuardedRhs at conditions body) = do
      conds <- values (statement offsets "guard") conditions
      result <- expressionAst offsets body
      pure (object ["conds" .= conds, "body" .= result, "span" .= spanValue offsets at])

literal :: SourceOffsets -> H.Literal Ann -> Conversion [Pair]
literal offsets lit = case lit of
  H.Int _ number text -> pure (fields "int" (show number) text)
  H.Frac _ _ text -> pure (fields "frac" (filter (/= '_') text) text)
  H.Char _ value text -> pure (fields "char" [value] text)
  H.String _ value text -> pure (fields "string" value text)
  _ -> unsupported offsets (H.ann lit) "Unboxed literals are not supported."
  where
    fields kind value text = ["type" .= (kind :: String), "value" .= (value :: String), "text" .= (text :: String)]

expressionAst :: SourceOffsets -> H.Exp Ann -> Json
expressionAst offsets expression = case expression of
  H.Var at (H.Special _ (H.ExprHole _)) -> pure (node offsets at "wild" [])
  H.Con at (H.Special _ (H.ExprHole _)) -> pure (node offsets at "wild" [])
  H.Var at (H.UnQual _ (H.Ident _ "_")) -> pure (node offsets at "wild" [])
  H.Var at name -> node offsets at "var" <$> qualified offsets name
  H.Con at name -> node offsets at "con" <$> qualified offsets name
  H.Lit at lit -> node offsets at "lit" . (:[]) . ("lit" .=) . object <$> literal offsets lit
  H.App at fn arg -> make at "app" [field "fn" (next fn), field "arg" (next arg)]
  H.Paren at expr -> make at "paren" [field "e" (next expr)]
  H.InfixApp at _ _ _ -> make at "infix" [field "items" (toJSON <$> flatten expression [])]
  H.NegApp at _ -> make at "infix" [field "items" (toJSON <$> flatten expression [])]
  H.If at cond yes no -> make at "if" [field "c" (next cond), field "t" (next yes), field "e" (next no)]
  H.Lambda at pats body -> make at "lam" [field "pats" (values (patternAst offsets) pats), field "body" (next body)]
  H.Let at decls body -> make at "let" [field "decls" (bindings offsets decls), field "body" (next body)]
  H.Case at scrut alternatives -> make at "case" [field "scrut" (next scrut), field "alts" (values alternative alternatives)]
  H.Do at stmts -> make at "do" [field "stmts" (values (statement offsets "expr") stmts)]
  H.List at [] -> pure (node offsets at "con" ["name" .= ("[]" :: String)])
  H.List at items -> make at "list" [field "items" (values next items)]
  H.Tuple at H.Boxed items -> make at "tuple" [field "items" (values next items)]
  H.ListComp at body qualifiers -> make at "comp" [field "e" (next body), field "quals" (values qualifier qualifiers)]
  H.EnumFrom at from -> make at "range" [field "from" (next from)]
  H.EnumFromTo at from to -> make at "range" [field "from" (next from), field "to" (next to)]
  H.EnumFromThen at from step -> make at "range" [field "from" (next from), field "then" (next step)]
  H.EnumFromThenTo at from step to -> make at "range" [field "from" (next from), field "then" (next step), field "to" (next to)]
  H.LeftSection at expr op -> make at "lsection" [field "e" (next expr), field "op" (operator offsets op)]
  H.RightSection at op expr -> make at "rsection" [field "e" (next expr), field "op" (operator offsets op)]
  H.ExpTypeSig at expr typ -> make at "sig" [field "e" (next expr), field "type" (signature offsets typ)]
  H.RecConstr at name fields -> make at "record"
    [field "con" (node offsets (H.ann name) "con" <$> qualified offsets name), field "fields" (values recordField fields)]
  H.RecUpdate at expr fields -> make at "update" [field "e" (next expr), field "fields" (values recordField fields)]
  _ -> unsupported offsets (H.ann expression) "This expression is not supported by the graph compiler."
  where
    make at kind fields = node offsets at kind <$> sequence fields
    next = expressionAst offsets
    flatten expr rest = case expr of
      H.InfixApp _ left op right -> do
        opValue <- operator offsets op
        after <- flatten right rest
        flatten left (object ["op" .= opValue] : after)
      H.NegApp at inner -> do
        after <- flatten inner rest
        let sign = case H.srcInfoPoints at of
              location : _ -> H.SrcSpanInfo location []
              [] -> at
        pure (object ["neg" .= True, "span" .= spanValue offsets sign] : after)
      _ -> (:rest) <$> next expr
    alternative (H.Alt at pat rhs wheres) = do
      lhs <- patternAst offsets pat
      body <- rightHandSide offsets rhs wheres
      pure (object ["pat" .= lhs, "rhs" .= body, "span" .= spanValue offsets at])
    qualifier entry = case entry of
      H.QualStmt _ stmt -> statement offsets "guard" stmt
      _ -> unsupported offsets (H.ann entry) "Transform list comprehensions are not supported."
    recordField entry = case entry of
      H.FieldUpdate at name expr -> update at name (next expr)
      H.FieldPun at name -> update at name (node offsets (H.ann name) "var" <$> qualified offsets name)
      _ -> unsupported offsets (H.ann entry) "Record field wildcards are not supported."
    update at name rhs = do
      label <- qualifiedText offsets name
      value <- rhs
      pure (object ["name" .= label, "value" .= value, "span" .= spanValue offsets at])

statement :: SourceOffsets -> String -> H.Stmt Ann -> Json
statement offsets lexicalKind stmt = case stmt of
  H.Generator at pat body -> make at "bind" [field "pat" (patternAst offsets pat), field "e" (next body)]
  H.Qualifier at body -> make at lexicalKind [field "e" (next body)]
  H.LetStmt at decls -> make at "let" [field "decls" (bindings offsets decls)]
  _ -> unsupported offsets (H.ann stmt) "Recursive statements are not supported."
  where
    make at kind fields = node offsets at kind <$> sequence fields
    next = expressionAst offsets

patternAst :: SourceOffsets -> H.Pat Ann -> Json
patternAst offsets pat = case pat of
  H.PVar at name -> pure (node offsets at "pvar" ["name" .= nameText name])
  H.PWildCard at -> pure (node offsets at "pwild" [])
  H.PLit at sign lit -> do
    litFields <- literal offsets lit
    let negative = case sign of
          H.Negative _ -> ["negative" .= True]
          H.Signless _ -> []
    pure (node offsets at "plit" ["lit" .= object (litFields ++ negative)])
  H.PApp at name args -> do
    fields <- qualified offsets name
    argsField <- field "args" (values next args)
    pure (node offsets at "pcon" (argsField : fields))
  H.PParen at inner -> withField ("span" .= spanValue offsets at) <$> next inner
  H.PTuple at H.Boxed args -> make at "ptuple" [field "items" (values next args)]
  H.PList at args -> make at "plist" [field "items" (values next args)]
  H.PInfixApp at _ _ _ -> make at "pinfix" [field "items" (toJSON <$> flatten pat [])]
  H.PAsPat at name inner -> make at "pas" [pure ("name" .= nameText name), field "pat" (next inner)]
  H.PIrrPat at inner -> make at "plazy" [field "pat" (next inner)]
  H.PBangPat at inner -> make at "pbang" [field "pat" (next inner)]
  H.PRec at name fields -> make at "prec"
    [field "con" (node offsets (H.ann name) "con" <$> qualified offsets name), field "fields" (values recordPattern fields)]
  _ -> unsupported offsets (H.ann pat) "This pattern is not supported by the graph compiler."
  where
    make at kind fields = node offsets at kind <$> sequence fields
    next = patternAst offsets
    flatten current rest = case current of
      H.PInfixApp _ left name right -> do
        opValue <- operator offsets (H.QConOp (H.ann name) name)
        after <- flatten right rest
        flatten left (object ["op" .= opValue] : after)
      _ -> (:rest) <$> next current
    recordPattern entry = case entry of
      H.PFieldPat at name inner -> record at name (next inner)
      H.PFieldPun at name -> do
        label <- qualifiedText offsets name
        record at name (pure (node offsets (H.ann name) "pvar" ["name" .= label]))
      _ -> unsupported offsets (H.ann entry) "Record field pattern wildcards are not supported."
    record at name inner = do
      label <- qualifiedText offsets name
      child <- inner
      pure (object ["name" .= label, "pat" .= child, "span" .= spanValue offsets at])
