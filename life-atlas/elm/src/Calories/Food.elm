module Calories.Food exposing (Food, FoodId(..), all, byId, byName, manualEntry, search)

{-| The hardcoded food database.

Energy values are kcal per 100 g, uniformly — including for drinks, which are
normally labelled per 100 ml. Those were converted by dividing by the liquid's
density: 0.99 for wine and Sekt, 1.01 for beer, 1.02 for Radler and Mate,
1.03 for milk, cocoa and milk coffee, 1.04 for cola and milk drinks, 1.05 for
juice and smoothies, 1.30 for syrup. Everything here is therefore weighed on a
scale, never measured by volume.

Entries reference foods by name, so a food's name is its persisted identity —
renaming one orphans existing entries. Source code uses `FoodId` instead: presets
therefore cannot refer to a misspelled or nonexistent food.

-}


type alias Food =
    { id : FoodId
    , name : String
    , kcalPer100g : Float
    }


type FoodId
    = Apfel
    | Apfelmark
    | AsiaKnusperstange
    | BackfischBrokkoli
    | BackfischBordelaise
    | Bagel
    | BananeOhneSchale
    | Bananenbrot
    | BelegtesBroetchen
    | Bier
    | Bierkaese
    | Bionella
    | BlackForestTofu
    | Bockwurst
    | Bolognese
    | Bratkartoffeln
    | Bratoel
    | Bratwurst
    | BratwurstImBroetchen
    | Breadsticks
    | Brezel
    | Broetchen
    | Burger
    | Burgersosse
    | Butter
    | Butterbrot
    | Butterkaese
    | Buttertoast
    | Camembert
    | Cheddar
    | ChickenNuggets
    | Chili
    | Chips
    | Cola
    | ColdLatteEspresso
    | Cornflakes
    | Corny
    | Corona
    | CremeFraiche
    | Croissant
    | CustardKuchen
    | Dal
    | EiMitSchale
    | EiAufstrich
    | ElinasJoghurtMitHonig
    | ErdbeerDrink
    | ErdnussGeroestetOhneSchale
    | Erdnussbutter
    | FalafelHalloumi
    | Feta
    | Fischstaebchen
    | Frikadellen
    | Frischeiwaffel
    | Frischkaese
    | FrostaHaehnchenpfanne
    | FulfillBarCaramel
    | Gefluegelbockwurst
    | Gefluegelsalat
    | Gemueseeintopf
    | Gemuesesosse
    | Gnocchi
    | Gouda
    | Graubrot
    | Grillkaese
    | Gurke
    | Haferbrei
    | Haferflocken
    | Haferkeks
    | HaehnchenbrustRoh
    | HalloumiKaese
    | HawaiiToast
    | Honig
    | HuehnerNudeltopf
    | Huehnerfrikassee
    | JeverPilsener
    | Joghurt
    | Kakao
    | Kartoffelgratin
    | Kartoffelpuffer
    | Kartoffeltopf
    | KaeseOmelette
    | Kaesebroetchen
    | Kaesefondue
    | Kaesekuchen
    | Kaesespaetzle
    | KeksGenerisch
    | Ketchup
    | KinderPinguin
    | Kirschsaft
    | Kiwi
    | Knabbertiere
    | Knoblauchsosse
    | Koernerbrot
    | KoernigerFrischkaese
    | Kroketten
    | Kruellkuchen
    | KuchenGenerisch
    | Laugenbroetchen
    | Leberwurst
    | Lebkuchen
    | LeichtUndCross
    | Loeffelbiscuit
    | ManuellerEintrag
    | Marmelade
    | Mate
    | MilchDreiAchtProzentFett
    | Milchmaeuse
    | Milchreis
    | MiniQuiche
    | Moehre
    | Moehrenkuchen
    | Monte
    | Mozzarella
    | Muffin
    | Muehlenmett
    | NicNacs
    | NudelnGekocht
    | Nutella
    | NuernbergerWuerstchen
    | Nussecke
    | OldAmsterdam
    | Oliven
    | Paella
    | Parmesan
    | Pastete
    | Pesto
    | PfannkuchenSelbstgemachtOhneBelag
    | Pflaumenmuss
    | PhiladelphiaTorte
    | PiccoloTrocken
    | PickUpKeks
    | PilzeGebraten
    | Pizza
    | Pizzaschnecke
    | Poffertjes
    | Pommersche
    | Pringles
    | ProteinWrap
    | Pudding
    | Quarkspeise
    | Quesadillas
    | Radler
    | Rahmspinat
    | RamenTrocken
    | ReisGekocht
    | RitasEintopf
    | Roggenbroetchen
    | Rosinenbroetchen
    | Ruehrei
    | Saft
    | Salami
    | Salzkartoffeln
    | SateSauce
    | SchinkenwurstVegan
    | SchokoZwieback
    | Schokocreme
    | Schokocroissant
    | Schokolade
    | Schwarzbrot
    | Sekt
    | Senf
    | Shakshuka
    | Sirup
    | Smoothie
    | Sonnenblumenoel
    | SpeckGebraten
    | Spiegelei
    | StracciatellaJoghurt
    | Suppe
    | Sushi
    | Teewurst
    | Teigtaschen
    | Thunfisch
    | Tiefkuehlpommes
    | Toastbrot
    | Toffifee
    | Tomaten
    | Tomatensauce
    | TortelliniGekocht
    | Traube
    | Vanillesosse
    | Vollkorntoast
    | WalnussKartoffelbrot
    | Wedges
    | Wein
    | Weissbrot
    | Zimtmandeln
    | Zimtos
    | Zimtschnecke
    | Zucker
    | Zuckerjoghurt
    | Zuckermuesli
    | Zwieback
    | Zwiebelbrot


{-| The stand-in for energy that was never weighed — a restaurant meal, a number
off a packet. Not really a food, and it does not pretend to be: at 100 kcal per
100 g one gram is one kilocalorie, so the weight field reads straight off as
calories.

It is named here rather than spelled out where it is used so the view can
recognise it and leave the weight column blank, since "650 g" printed beside
"650 kcal" would be a lie.

-}
manualEntry : String
manualEntry =
    "Manueller Eintrag"


all : List Food
all =
    [ food Apfel "Apfel" 54
    , food Apfelmark "Apfelmark" 53
    , food AsiaKnusperstange "Asia-Knusperstange" 254
    , food BackfischBrokkoli "Backfisch Brokkoli" 123
    , food BackfischBordelaise "Backfisch Bordelaise" 172
    , food Bagel "Bagel" 294
    , food BananeOhneSchale "Banane (ohne Schale)" 93
    , food Bananenbrot "Bananenbrot" 225
    , food BelegtesBroetchen "Belegtes Brötchen" 350
    , food Bier "Bier" 40
    , food Bierkaese "Bierkäse" 420
    , food Bionella "Bionella" 598
    , food BlackForestTofu "Black Forest Tofu" 248
    , food Bockwurst "Bockwurst" 291
    , food Bolognese "Bolognese" 130
    , food Bratkartoffeln "Bratkartoffeln" 130
    , food Bratoel "Bratöl" 884
    , food Bratwurst "Bratwurst" 300
    , food BratwurstImBroetchen "Bratwurst im Brötchen" 290
    , food Breadsticks "Breadsticks" 412
    , food Brezel "Brezel" 380
    , food Broetchen "Brötchen" 310
    , food Burger "Burger" 250
    , food Burgersosse "Burgersoße" 321
    , food Butter "Butter" 750
    , food Butterbrot "Butterbrot" 350
    , food Butterkaese "Butterkäse" 350
    , food Buttertoast "Buttertoast" 266
    , food Camembert "Camembert" 275
    , food Cheddar "Cheddar" 402
    , food ChickenNuggets "Chicken Nuggets" 224
    , food Chili "Chili" 100
    , food Chips "Chips" 530
    , food Cola "Cola" 38
    , food ColdLatteEspresso "Cold Latte Espresso" 54
    , food Cornflakes "Cornflakes" 380
    , food Corny "Corny" 434
    , food Corona "Corona" 42
    , food CremeFraiche "Creme Fraiche" 293
    , food Croissant "Croissant" 280
    , food CustardKuchen "Custard Kuchen" 435
    , food Dal "Dal" 135
    , food EiMitSchale "Ei (mit Schale)" 120
    , food EiAufstrich "Ei-Aufstrich" 308
    , food ElinasJoghurtMitHonig "Elinas Joghurt mit Honig" 146
    , food ErdbeerDrink "Erdbeer-Drink" 63
    , food ErdnussGeroestetOhneSchale "Erdnuss (geröstet, ohne Schale)" 600
    , food Erdnussbutter "Erdnussbutter" 588
    , food FalafelHalloumi "Falafel / Halloumi" 170
    , food Feta "Feta" 264
    , food Fischstaebchen "Fischstäbchen" 200
    , food Frikadellen "Frikadellen" 187
    , food Frischeiwaffel "Frischeiwaffel" 291
    , food Frischkaese "Frischkäse" 240
    , food FrostaHaehnchenpfanne "Frosta-Hähnchenpfanne" 102
    , food FulfillBarCaramel "Fulfill-Bar (Caramel)" 372
    , food Gefluegelbockwurst "Geflügelbockwurst" 160
    , food Gefluegelsalat "Geflügelsalat" 198
    , food Gemueseeintopf "Gemüseeintopf" 50
    , food Gemuesesosse "Gemüsesoße" 130
    , food Gnocchi "Gnocchi" 170
    , food Gouda "Gouda" 356
    , food Graubrot "Graubrot" 230
    , food Grillkaese "Grillkäse" 323
    , food Gurke "Gurke" 15
    , food Haferbrei "Haferbrei" 250
    , food Haferflocken "Haferflocken" 371
    , food Haferkeks "Haferkeks" 491
    , food HaehnchenbrustRoh "Hähnchenbrust (roh)" 102
    , food HalloumiKaese "Halloumi-Käse" 380
    , food HawaiiToast "Hawaii-Toast" 250
    , food Honig "Honig" 304
    , food HuehnerNudeltopf "Hühner-Nudeltopf" 47
    , food Huehnerfrikassee "Hühnerfrikassee" 154
    , food JeverPilsener "Jever Pilsener" 40
    , food Joghurt "Joghurt" 53
    , food Kakao "Kakao" 68
    , food Kartoffelgratin "Kartoffelgratin" 150
    , food Kartoffelpuffer "Kartoffelpuffer" 113
    , food Kartoffeltopf "Kartoffeltopf" 59
    , food KaeseOmelette "Käse-Omelette" 200
    , food Kaesebroetchen "Käsebrötchen" 300
    , food Kaesefondue "Käsefondue" 400
    , food Kaesekuchen "Käsekuchen" 300
    , food Kaesespaetzle "Käsespätzle" 250
    , food KeksGenerisch "Keks (generisch)" 475
    , food Ketchup "Ketchup" 85
    , food KinderPinguin "Kinder-Pinguin" 450
    , food Kirschsaft "Kirschsaft" 52
    , food Kiwi "Kiwi" 50
    , food Knabbertiere "Knabbertiere" 456
    , food Knoblauchsosse "Knoblauchsoße" 371
    , food Koernerbrot "Körnerbrot" 250
    , food KoernigerFrischkaese "Körniger Frischkäse" 97
    , food Kroketten "Kroketten" 188
    , food Kruellkuchen "Krüllkuchen" 472
    , food KuchenGenerisch "Kuchen (generisch)" 300
    , food Laugenbroetchen "Laugenbrötchen" 270
    , food Leberwurst "Leberwurst" 219
    , food Lebkuchen "Lebkuchen" 400
    , food LeichtUndCross "Leicht und Cross" 367
    , food Loeffelbiscuit "Löffelbiscuit" 400
    , food ManuellerEintrag manualEntry 100
    , food Marmelade "Marmelade" 158
    , food Mate "Mate" 20
    , food MilchDreiAchtProzentFett "Milch 3.8% Fett" 65
    , food Milchmaeuse "Milchmäuse" 567
    , food Milchreis "Milchreis" 130
    , food MiniQuiche "Mini-Quiche" 326
    , food Moehre "Möhre" 32
    , food Moehrenkuchen "Möhrenkuchen" 300
    , food Monte "Monte" 182
    , food Mozzarella "Mozzarella" 235
    , food Muffin "Muffin" 400
    , food Muehlenmett "Mühlenmett" 74
    , food NicNacs "NicNac's" 530
    , food NudelnGekocht "Nudeln (gekocht)" 160
    , food Nutella "Nutella" 539
    , food NuernbergerWuerstchen "Nürnberger Würstchen" 350
    , food Nussecke "Nussecke" 485
    , food OldAmsterdam "Old Amsterdam" 401
    , food Oliven "Oliven" 150
    , food Paella "Paella" 130
    , food Parmesan "Parmesan" 398
    , food Pastete "Pastete" 222
    , food Pesto "Pesto" 262
    , food PfannkuchenSelbstgemachtOhneBelag "Pfannkuchen (selbstgemacht, ohne Belag)" 200
    , food Pflaumenmuss "Pflaumenmuß" 213
    , food PhiladelphiaTorte "Philadelphia-Torte" 340
    , food PiccoloTrocken "Piccolo (trocken)" 80
    , food PickUpKeks "Pick Up (Keks)" 510
    , food PilzeGebraten "Pilze (gebraten)" 150
    , food Pizza "Pizza" 250
    , food Pizzaschnecke "Pizzaschnecke" 342
    , food Poffertjes "Poffertjes" 320
    , food Pommersche "Pommersche" 221
    , food Pringles "Pringles" 522
    , food ProteinWrap "Protein-Wrap" 310
    , food Pudding "Pudding" 100
    , food Quarkspeise "Quarkspeise" 80
    , food Quesadillas "Quesadillas" 293
    , food Radler "Radler" 39
    , food Rahmspinat "Rahmspinat" 55
    , food RamenTrocken "Ramen (trocken)" 405
    , food ReisGekocht "Reis (gekocht)" 150
    , food RitasEintopf "Ritas Eintopf" 55
    , food Roggenbroetchen "Roggenbrötchen" 259
    , food Rosinenbroetchen "Rosinenbrötchen" 319
    , food Ruehrei "Rührei" 160
    , food Saft "Saft" 45
    , food Salami "Salami" 407
    , food Salzkartoffeln "Salzkartoffeln" 70
    , food SateSauce "Saté-Sauce" 220
    , food SchinkenwurstVegan "Schinkenwurst (vegan)" 116
    , food SchokoZwieback "Schoko-Zwieback" 472
    , food Schokocreme "Schokocreme" 598
    , food Schokocroissant "Schokocroissant" 400
    , food Schokolade "Schokolade" 535
    , food Schwarzbrot "Schwarzbrot" 245
    , food Sekt "Sekt" 81
    , food Senf "Senf" 66
    , food Shakshuka "Shakshuka" 110
    , food Sirup "Sirup" 224
    , food Smoothie "Smoothie" 57
    , food Sonnenblumenoel "Sonnenblumenöl" 884
    , food SpeckGebraten "Speck (gebraten)" 500
    , food Spiegelei "Spiegelei" 140
    , food StracciatellaJoghurt "Stracciatella-Joghurt" 146
    , food Suppe "Suppe" 34
    , food Sushi "Sushi" 150
    , food Teewurst "Teewurst" 252
    , food Teigtaschen "Teigtaschen" 286
    , food Thunfisch "Thunfisch" 178
    , food Tiefkuehlpommes "Tiefkühlpommes" 150
    , food Toastbrot "Toastbrot" 250
    , food Toffifee "Toffifee" 521
    , food Tomaten "Tomaten" 20
    , food Tomatensauce "Tomatensauce" 40
    , food TortelliniGekocht "Tortellini (gekocht)" 175
    , food Traube "Traube" 67
    , food Vanillesosse "Vanillesoße" 490
    , food Vollkorntoast "Vollkorntoast" 250
    , food WalnussKartoffelbrot "Walnuss-Kartoffelbrot" 276
    , food Wedges "Wedges" 123
    , food Wein "Wein" 84
    , food Weissbrot "Weißbrot" 265
    , food Zimtmandeln "Zimtmandeln" 610
    , food Zimtos "Zimtos" 431
    , food Zimtschnecke "Zimtschnecke" 436
    , food Zucker "Zucker" 387
    , food Zuckerjoghurt "Zuckerjoghurt" 81
    , food Zuckermuesli "Zuckermüsli" 450
    , food Zwieback "Zwieback" 395
    , food Zwiebelbrot "Zwiebelbrot" 270
    ]


food : FoodId -> String -> Float -> Food
food id name kcalPer100g =
    { id = id
    , name = name
    , kcalPer100g = kcalPer100g
    }


byId : FoodId -> Maybe Food
byId id =
    all
        |> List.filter (\candidate -> candidate.id == id)
        |> List.head


{-| Exact lookup, ignoring case and surrounding whitespace.
-}
byName : String -> Maybe Food
byName name =
    let
        needle =
            normalize name
    in
    all
        |> List.filter (\candidate -> normalize candidate.name == needle)
        |> List.head


{-| Substring search for the autocomplete, prefix matches first.
An empty query lists the whole database.
-}
search : String -> List Food
search query =
    let
        needle =
            normalize query
    in
    if needle == "" then
        all

    else
        let
            ( prefixMatches, otherMatches ) =
                all
                    |> List.filter (\candidate -> String.contains needle (normalize candidate.name))
                    |> List.partition (\candidate -> String.startsWith needle (normalize candidate.name))
        in
        prefixMatches ++ otherMatches


normalize : String -> String
normalize =
    String.trim >> String.toLower
