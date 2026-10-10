module CatalogTest exposing (suite)

import Calories.Catalog as Catalog exposing (Catalog)
import Calories.Food as SeedFood
import Calories.Preset as SeedPreset
import Expect
import Test exposing (Test, describe, test)


catalog : String -> String -> Catalog
catalog foodsText presetsText =
    Catalog.fromFiles { foods = ( "Foods.md", foodsText ), presets = ( "Presets.md", presetsText ) }


foods : String
foods =
    """# Foods

Some intro text | with a pipe.

| Food | kcal per 100 g | Categories |
|---|--:|---|
| Apfel | 54 | |
| Milch 3.8% Fett | 64,5 | |
| Bier | 40 | Alcohol,  late night |
| Kaffee | 2 | caffeine
| Manueller Eintrag | 100 | manual |
| Broken | lots | |
| apfel | 60 | |
"""


presets : String
presets =
    """# Presets

- a list item before any preset is ignored

## Milchkaffee #favorite
- Milch 3.8% Fett: 160 g
- Kaffee: 150

## Apfelschorle
- Apfel: 100 g
- Wasser: 200 g
- Kaffee: lots

## Leer
"""


suite : Test
suite =
    describe "Calories.Catalog"
        [ describe "foods"
            [ test "reads the table, decimal commas and categories included" <|
                \_ ->
                    (catalog foods "").foods
                        |> List.map (\f -> ( f.name, f.kcalPer100g, f.categories ))
                        |> Expect.equal
                            [ ( "Apfel", 54, [] )
                            , ( "Milch 3.8% Fett", 64.5, [] )
                            , ( "Bier", 40, [ "alcohol", "late night" ] )
                            , ( "Kaffee", 2, [ "caffeine" ] )
                            , ( "Manueller Eintrag", 100, [ "manual" ] )
                            ]
            , test "reports unreadable rows and duplicates with their line" <|
                \_ ->
                    (catalog foods "").problems
                        |> Expect.equal
                            [ "Foods.md, line 12: “lots” isn't a number of kcal for “Broken”."
                            , "Foods.md, line 13: “apfel” is listed twice; the first one counts."
                            ]
            , test "looks foods up ignoring case and spacing" <|
                \_ ->
                    Catalog.food (catalog foods "") "  milch  3.8% FETT "
                        |> Maybe.map .name
                        |> Expect.equal (Just "Milch 3.8% Fett")
            , test "the manual food is recognised by its category" <|
                \_ ->
                    (catalog foods "").foods
                        |> List.filter Catalog.isManual
                        |> List.map .name
                        |> Expect.equal [ "Manueller Eintrag" ]
            , test "search puts prefix matches first" <|
                \_ ->
                    Catalog.searchFoods (catalog foods "") "ka"
                        |> List.map .name
                        |> Expect.equal [ "Kaffee" ]
            ]
        , describe "presets"
            [ test "reads headings, items and favorites" <|
                \_ ->
                    (catalog foods presets).presets
                        |> List.map (\p -> ( p.name, p.favorite, List.map (\i -> ( i.food, i.grams )) p.items ))
                        |> Expect.equal
                            [ ( "Milchkaffee", True, [ ( "Milch 3.8% Fett", 160 ), ( "Kaffee", 150 ) ] )
                            , ( "Apfelschorle", False, [ ( "Apfel", 100 ), ( "Wasser", 200 ) ] )
                            , ( "Leer", False, [] )
                            ]
            , test "reports bad items, empty presets and unknown foods" <|
                \_ ->
                    (catalog foods presets).problems
                        |> List.filter (String.startsWith "Foods.md" >> not)
                        |> Expect.equal
                            [ "Presets.md, line 12: “lots” isn't an amount in grams for “Kaffee”."
                            , "Presets.md, “Leer” has no foods."
                            , "Preset “Apfelschorle” uses “Wasser”, which isn't in Foods.md."
                            ]
            , test "favorites are the presets marked #favorite" <|
                \_ ->
                    Catalog.favorites (catalog foods presets)
                        |> List.map .name
                        |> Expect.equal [ "Milchkaffee" ]
            , test "preset kcal from the foods file" <|
                \_ ->
                    Catalog.kcalOf (catalog foods presets) "Milch 3.8% Fett" 200
                        |> Expect.equal (Just 129)
            ]
        , describe "seed"
            [ test "reads back without problems" <|
                \_ ->
                    (catalog Catalog.seed.foods Catalog.seed.presets).problems
                        |> Expect.equal []
            , test "has every built-in food, plus coffee" <|
                \_ ->
                    (catalog Catalog.seed.foods Catalog.seed.presets).foods
                        |> List.length
                        |> Expect.equal (List.length SeedFood.all + 1)
            , test "keeps the built-in presets in their order, with their favorites" <|
                \_ ->
                    let
                        read =
                            catalog Catalog.seed.foods Catalog.seed.presets
                    in
                    -- Favorites now follow the file's order.
                    ( List.map .name read.presets, List.sort (List.map .name (Catalog.favorites read)) )
                        |> Expect.equal ( List.map .name SeedPreset.all, List.sort (List.map .name SeedPreset.favorites) )
            , test "gives the obvious foods their categories" <|
                \_ ->
                    let
                        read =
                            catalog Catalog.seed.foods Catalog.seed.presets

                        categoriesOf name =
                            Catalog.food read name |> Maybe.map .categories
                    in
                    List.map categoriesOf [ "Bier", "Kaffee", "Manueller Eintrag", "Apfel" ]
                        |> Expect.equal [ Just [ "alcohol" ], Just [ "caffeine" ], Just [ "manual" ], Just [] ]
            ]
        ]
