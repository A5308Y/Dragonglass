module Calories.Catalog exposing
    ( Catalog
    , Food
    , Item
    , Preset
    , empty
    , favorites
    , food
    , foodsFile
    , fromFiles
    , isManual
    , kcalOf
    , preset
    , presetsFile
    , searchFoods
    , searchPresets
    , seed
    )

{-| The foods and presets, read from two notes in the vault so they can be
edited in Obsidian, on the phone too:

  - Life Atlas/Foods.md: a table of foods with kcal per 100 g and optional
    categories (e.g. `caffeine`, `alcohol`).
  - Life Atlas/Presets.md: one heading per preset, its foods below as
    `- Food: grams`. `#favorite` in the heading puts it among the favorites.

The log refers to foods by name, so renaming a food here orphans the entries
that use the old name; they keep their grams but lose their calories.

Lines that can't be read are skipped and reported in `problems`, so one typo
doesn't take the whole list down.

-}

import Calories.Food as Seed
import Calories.Preset as SeedPreset
import Dict
import Set


type alias Catalog =
    { foods : List Food
    , presets : List Preset
    , problems : List String
    }


type alias Food =
    { name : String
    , kcalPer100g : Float
    , categories : List String
    }


type alias Preset =
    { name : String
    , items : List Item
    , favorite : Bool
    }


type alias Item =
    { food : String
    , grams : Int
    }


empty : Catalog
empty =
    { foods = [], presets = [], problems = [] }


{-| The category of the food whose amount is entered in kcal rather than grams:
at 100 kcal per 100 g, the weight field reads straight off as calories.
-}
manualCategory : String
manualCategory =
    "manual"


isManual : Food -> Bool
isManual f =
    List.member manualCategory f.categories



-- LOOKUP


{-| Exact lookup, ignoring case and surrounding whitespace.
-}
food : Catalog -> String -> Maybe Food
food catalog name =
    find .name name catalog.foods


preset : Catalog -> String -> Maybe Preset
preset catalog name =
    find .name name catalog.presets


find : (a -> String) -> String -> List a -> Maybe a
find nameOf name items =
    let
        needle =
            normalize name
    in
    items
        |> List.filter (\item -> normalize (nameOf item) == needle)
        |> List.head


kcalOf : Catalog -> String -> Int -> Maybe Float
kcalOf catalog name grams =
    food catalog name |> Maybe.map (\f -> f.kcalPer100g * toFloat grams / 100)


favorites : Catalog -> List Preset
favorites catalog =
    List.filter .favorite catalog.presets


{-| Substring search for the autocomplete, prefix matches first. An empty query
lists everything.
-}
searchFoods : Catalog -> String -> List Food
searchFoods catalog =
    search .name catalog.foods


searchPresets : Catalog -> String -> List Preset
searchPresets catalog =
    search .name catalog.presets


search : (a -> String) -> List a -> String -> List a
search nameOf items query =
    let
        needle =
            normalize query
    in
    if needle == "" then
        items

    else
        let
            ( prefixMatches, otherMatches ) =
                items
                    |> List.filter (\item -> String.contains needle (normalize (nameOf item)))
                    |> List.partition (\item -> String.startsWith needle (normalize (nameOf item)))
        in
        prefixMatches ++ otherMatches


normalize : String -> String
normalize =
    String.words >> String.join " " >> String.toLower



-- PARSING


{-| Both files, with every problem prefixed by the file it is in. A missing file
reads as empty. Preset items naming a food that isn't in the foods file are
reported but kept, so the preset still logs the others.
-}
fromFiles : { foods : ( String, String ), presets : ( String, String ) } -> Catalog
fromFiles files =
    let
        ( foodsPath, foodsText ) =
            files.foods

        ( presetsPath, presetsText ) =
            files.presets

        ( foods, foodProblems ) =
            parseFoods foodsText

        ( presets, presetProblems ) =
            parsePresets presetsText

        known =
            foods |> List.map (.name >> normalize) |> Set.fromList

        unknownItems =
            presets
                |> List.concatMap
                    (\p ->
                        p.items
                            |> List.filter (\item -> not (Set.member (normalize item.food) known))
                            |> List.map (\item -> "Preset “" ++ p.name ++ "” uses “" ++ item.food ++ "”, which isn't in " ++ foodsPath ++ ".")
                    )
    in
    { foods = foods
    , presets = presets
    , problems =
        List.map (\p -> foodsPath ++ ", " ++ p) foodProblems
            ++ List.map (\p -> presetsPath ++ ", " ++ p) presetProblems
            ++ unknownItems
    }


{-| Table rows: `| name | kcal per 100 g | categories |`. The header row and the
separator row are skipped; so is anything outside the table.
-}
parseFoods : String -> ( List Food, List String )
parseFoods text =
    let
        rows =
            String.lines text
                |> List.indexedMap (\i line -> ( i + 1, String.trim line ))
                |> List.filter (\( _, line ) -> String.startsWith "|" line)
                |> List.filter (\( _, line ) -> not (isSeparator line))
                -- The header.
                |> List.drop 1

        step ( lineNumber, line ) ( foods, problems, seen ) =
            case parseFoodRow line of
                Ok f ->
                    if Set.member (normalize f.name) seen then
                        ( foods, problems ++ [ lineLabel lineNumber ++ "“" ++ f.name ++ "” is listed twice; the first one counts." ], seen )

                    else
                        ( foods ++ [ f ], problems, Set.insert (normalize f.name) seen )

                Err problem ->
                    ( foods, problems ++ [ lineLabel lineNumber ++ problem ], seen )

        ( parsed, found, _ ) =
            List.foldl step ( [], [], Set.empty ) rows
    in
    ( parsed, found )


isSeparator : String -> Bool
isSeparator line =
    String.all (\c -> c == '|' || c == '-' || c == ':' || c == ' ') line


cells : String -> List String
cells line =
    let
        inner =
            line
                |> String.dropLeft 1
                |> (\s ->
                        if String.endsWith "|" s then
                            String.dropRight 1 s

                        else
                            s
                   )
    in
    String.split "|" inner |> List.map String.trim


parseFoodRow : String -> Result String Food
parseFoodRow line =
    case cells line of
        name :: kcal :: rest ->
            if name == "" then
                Err "a food without a name."

            else
                case parseNumber kcal of
                    Just value ->
                        if value >= 0 then
                            Ok
                                { name = String.words name |> String.join " "
                                , kcalPer100g = value
                                , categories = rest |> List.head |> Maybe.map parseCategories |> Maybe.withDefault []
                                }

                        else
                            Err ("“" ++ name ++ "” has negative calories.")

                    Nothing ->
                        Err ("“" ++ kcal ++ "” isn't a number of kcal for “" ++ name ++ "”.")

        _ ->
            Err "expected | food | kcal per 100 g | categories |."


parseCategories : String -> List String
parseCategories text =
    String.split "," text
        |> List.map (String.words >> String.join " " >> String.toLower)
        |> List.filter ((/=) "")


parseNumber : String -> Maybe Float
parseNumber text =
    text |> String.trim |> String.replace "," "." |> String.toFloat


lineLabel : Int -> String
lineLabel n =
    "line " ++ String.fromInt n ++ ": "


{-| `## Name` starts a preset, `- Food: grams` adds to it. Other lines (the
intro, frontmatter) are ignored.
-}
parsePresets : String -> ( List Preset, List String )
parsePresets text =
    let
        step ( lineNumber, line ) ( presets, problems ) =
            if String.startsWith "## " line then
                let
                    heading =
                        String.dropLeft 3 line |> String.words

                    favorite =
                        List.member "#favorite" (List.map String.toLower heading)

                    name =
                        heading |> List.filter (\w -> String.toLower w /= "#favorite") |> String.join " "
                in
                if name == "" then
                    ( presets, problems ++ [ lineLabel lineNumber ++ "a preset without a name." ] )

                else
                    ( presets ++ [ { name = name, items = [], favorite = favorite } ], problems )

            else if String.startsWith "- " line || String.startsWith "* " line then
                case List.reverse presets of
                    current :: before ->
                        case parseItem (String.dropLeft 2 line) of
                            Ok item ->
                                ( List.reverse ({ current | items = current.items ++ [ item ] } :: before), problems )

                            Err problem ->
                                ( presets, problems ++ [ lineLabel lineNumber ++ problem ] )

                    [] ->
                        ( presets, problems )

            else
                ( presets, problems )

        ( parsed, found ) =
            String.lines text
                |> List.indexedMap (\i line -> ( i + 1, String.trim line ))
                |> List.foldl step ( [], [] )

        names =
            List.foldl (\p acc -> Dict.update (normalize p.name) (Maybe.map ((+) 1) >> Maybe.withDefault 1 >> Just) acc) Dict.empty parsed

        duplicates =
            parsed
                |> List.filter (\p -> Dict.get (normalize p.name) names |> Maybe.map (\n -> n > 1) |> Maybe.withDefault False)
                |> List.map .name
                |> Set.fromList
                |> Set.toList
                |> List.map (\name -> "“" ++ name ++ "” is listed twice; the first one counts.")

        empties =
            parsed
                |> List.filter (.items >> List.isEmpty)
                |> List.map (\p -> "“" ++ p.name ++ "” has no foods.")
    in
    ( parsed, found ++ duplicates ++ empties )


{-| `Food: 300 g`, `Food: 300`. The last colon splits, so a food's name may
contain one.
-}
parseItem : String -> Result String Item
parseItem text =
    case String.indexes ":" text |> List.reverse |> List.head of
        Just at ->
            let
                name =
                    String.left at text |> String.words |> String.join " "

                amount =
                    String.dropLeft (at + 1) text |> String.trim

                number =
                    if String.endsWith "g" (String.toLower amount) then
                        String.dropRight 1 amount

                    else
                        amount
            in
            case parseNumber number of
                Just grams ->
                    if name == "" then
                        Err "an item without a food."

                    else if round grams <= 0 then
                        Err ("“" ++ name ++ "” needs more than 0 g.")

                    else
                        Ok { food = name, grams = round grams }

                Nothing ->
                    Err ("“" ++ amount ++ "” isn't an amount in grams for “" ++ name ++ "”.")

        Nothing ->
            Err ("“" ++ text ++ "”: write it as “Food: 100 g”.")



-- FILES


foodsFile : List Food -> String
foodsFile foods =
    let
        row f =
            "| " ++ f.name ++ " | " ++ formatNumber f.kcalPer100g ++ " | " ++ String.join ", " f.categories ++ " |"
    in
    String.join "\n"
        ([ "# Foods"
         , ""
         , "Calories per 100 g, for drinks too: weigh them rather than measuring by volume. Categories are optional and comma-separated, e.g. `caffeine` or `alcohol`. A food in the category `manual` is entered in kcal instead of grams."
         , ""
         , "Logged entries refer to foods by name: renaming a food here leaves its old entries without calories."
         , ""
         , "| Food | kcal per 100 g | Categories |"
         , "|---|--:|---|"
         ]
            ++ List.map row foods
        )
        ++ "\n"


presetsFile : List Preset -> String
presetsFile presets =
    let
        section p =
            [ ""
            , "## "
                ++ p.name
                ++ (if p.favorite then
                        " #favorite"

                    else
                        ""
                   )
            ]
                ++ List.map (\item -> "- " ++ item.food ++ ": " ++ String.fromInt item.grams ++ " g") p.items
    in
    String.join "\n"
        ([ "# Presets"
         , ""
         , "Shortcuts for portions you eat again and again. Picking one logs each of its foods as an ordinary entry, so editing a preset never changes what is already logged."
         , ""
         , "Each preset is a heading with its foods below, one per line as `- Food: grams`, using the names from Foods. `#favorite` in the heading puts the preset among the one-tap favorites."
         ]
            ++ List.concatMap section presets
        )
        ++ "\n"


formatNumber : Float -> String
formatNumber value =
    if toFloat (round value) == value then
        String.fromInt (round value)

    else
        String.fromFloat value


{-| The lists that used to be built in, for a vault that has no files yet.
-}
seed : { foods : String, presets : String }
seed =
    let
        categories name =
            if name == Seed.manualEntry then
                [ manualCategory ]

            else if List.member name [ "Bier", "Corona", "Radler", "Sekt", "Wein" ] then
                [ "alcohol" ]

            else if List.member name [ "Cola", "Cold Latte Espresso", "Mate", coffee.name ] then
                [ "caffeine" ]

            else
                []

        coffee =
            { name = "Kaffee", kcalPer100g = 2 }

        foods =
            (List.map (\f -> { name = f.name, kcalPer100g = f.kcalPer100g }) Seed.all ++ [ coffee ])
                |> List.sortBy (.name >> String.toLower)
                |> List.map (\f -> { name = f.name, kcalPer100g = f.kcalPer100g, categories = categories f.name })

        favoriteNames =
            List.map .name SeedPreset.favorites

        presets =
            SeedPreset.all
                |> List.map
                    (\p ->
                        { name = p.name
                        , favorite = List.member p.name favoriteNames
                        , items =
                            List.filterMap
                                (\item -> Seed.byId item.food |> Maybe.map (\f -> { food = f.name, grams = item.grams }))
                                p.items
                                -- The milk alone doesn't say there was coffee in it.
                                ++ (if p.name == "Milchkaffee" then
                                        [ { food = coffee.name, grams = 150 } ]

                                    else
                                        []
                                   )
                        }
                    )
    in
    { foods = foodsFile foods, presets = presetsFile presets }
