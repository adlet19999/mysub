from django.db import migrations


def set_existing_partners_city_almaty(apps, schema_editor):
    City = apps.get_model("mobile_api", "City")
    PartnerProfile = apps.get_model("common_api", "PartnerProfile")
    database = schema_editor.connection.alias

    almaty, _ = City.objects.using(database).get_or_create(
        name="Алматы",
        defaults={"display_order": 1, "is_active": True},
    )
    if not almaty.is_active:
        almaty.is_active = True
        almaty.save(update_fields=["is_active"])

    PartnerProfile.objects.using(database).filter(user_type="partner").update(city=almaty.name)


class Migration(migrations.Migration):
    dependencies = [
        ("common_api", "0009_businesscategory_allows_group_services"),
        ("mobile_api", "0002_city_directory"),
    ]

    operations = [
        migrations.RunPython(set_existing_partners_city_almaty, migrations.RunPython.noop),
    ]
