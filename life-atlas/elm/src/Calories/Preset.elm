module Calories.Preset exposing (Item, Preset, all, favorites)

{-| Named shortcuts for the portions that get weighed once and then eaten again
and again: the morning coffee, the usual bowl of cereal.

A preset is only an input shortcut, never a stored thing. Picking one logs its
items as ordinary entries, so the history records the actual foods at their
actual weights — which is what keeps the chart and the daily total honest, and
means editing a preset here never rewrites what is already logged.

These are the presets the Lamdera app had built in, now only the seed for
Life Atlas/Presets.md (see `Calories.Catalog.seed`).

-}

import Calories.Food as Food


type alias Item =
    { food : Food.FoodId
    , grams : Int
    }


type alias Preset =
    { name : String
    , items : List Item
    }


{-| Examples to adjust — the weights are guesses, not measurements. Weigh yours
once and put the real numbers in.
-}
all : List Preset
all =
    [ Preset "Backfisch"
        [ Item Food.BackfischBordelaise 400
        ]
    , Preset "Bier 330 ml"
        [ Item Food.Bier 333
        ]
    , Preset "Bier 500 ml"
        [ Item Food.Bier 505
        ]
    , Preset "Bratwurst im Brot mit Senf"
        [ Item Food.BratwurstImBroetchen 200
        ]
    , Preset "Custard Kuchen"
        [ Item Food.CustardKuchen 24
        ]
    , Preset "Banane"
        [ Item Food.BananeOhneSchale 65
        ]
    , Preset "Cornflakes"
        [ Item Food.Cornflakes 60
        , Item Food.MilchDreiAchtProzentFett 300
        ]
    , Preset "Elinas Becher (Honig)"
        [ Item Food.ElinasJoghurtMitHonig 150
        ]
    , Preset "Käsebrot"
        [ Item Food.Graubrot 50
        , Item Food.Butter 10
        , Item Food.Butterkaese 20
        ]
    , Preset "Milchkaffee"
        [ Item Food.MilchDreiAchtProzentFett 160
        ]
    , Preset "Restaurant"
        [ Item Food.ManuellerEintrag 1100
        ]
    , Preset "1 Apfel"
        [ Item Food.Apfel 150
        ]
    , Preset "1 Stück Pizza"
        [ Item Food.Pizza 350
        ]
    , Preset "1 Kugel Eis mit Waffel"
        [ Item Food.ManuellerEintrag 200
        ]
    ]


byName : String -> Maybe Preset
byName name =
    let
        needle =
            normalize name
    in
    all
        |> List.filter (\preset -> normalize preset.name == needle)
        |> List.head


{-| The small one-tap subset shown as pills. Cornflakes remains searchable in
`all`, but is deliberately not a favorite.
-}
favorites : List Preset
favorites =
    [ "Milchkaffee", "Banane", "Restaurant" ]
        |> List.filterMap byName


normalize : String -> String
normalize =
    String.trim >> String.toLower
